package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/agentdock-protocol/mcpcontract"
	"github.com/uvwt/nexusdock/internal/agentdock"
	"github.com/uvwt/nexusdock/internal/auth"
	"github.com/uvwt/nexusdock/internal/core"
	"github.com/uvwt/nexusdock/internal/recall"
)

func newNodeTestServer(t *testing.T) *Server {
	t.Helper()
	db, err := core.OpenSQLite(context.Background(), ":memory:", 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := core.EnsureSchema(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	store, err := agentdock.NewStore(db, "")
	if err != nil {
		t.Fatal(err)
	}
	return &Server{agentDock: store, agentDockHub: agentdock.NewHub(store), access: accessControl{auth: auth.NewService(db)}}
}

func TestPairingIssuesDeviceTokenWithoutAgentDockToken(t *testing.T) {
	server := newNodeTestServer(t)
	pairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/v1/nodes/pair", strings.NewReader(`{"code":"`+pairing.Code+`","device_id":"device_12345678","name":"DockMini"}`))
	response := httptest.NewRecorder()
	server.agentDockNodePair(response, request)
	if response.Code != http.StatusCreated {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var result protocol.PairResponse
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Node.ID == "" || result.DeviceToken == "" || strings.Contains(response.Body.String(), "endpoint") {
		t.Fatalf("unexpected pairing response: %s", response.Body.String())
	}
	principal, err := server.access.auth.Authenticate(t.Context(), result.DeviceToken)
	if err != nil || principal.Actor.Type != core.ActorDevice || principal.Actor.ID != result.Node.ID {
		t.Fatalf("device principal=%#v err=%v", principal, err)
	}
}

func TestNodeListReportsHubOnlineState(t *testing.T) {
	server := newNodeTestServer(t)
	pairing, _ := server.agentDock.CreatePairingCode(t.Context())
	if _, err := server.agentDock.Pair(t.Context(), agentdock.PairInput{Code: pairing.Code, DeviceID: "device_12345678", Name: "DockMini"}); err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	server.agentDockNodeList(response, httptest.NewRequest(http.MethodGet, "/v1/runtime/nodes", nil))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"online":false`) {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestNodeConnectDistinguishesInvalidTokenFromAuthBackendFailure(t *testing.T) {
	t.Run("invalid token", func(t *testing.T) {
		server := newNodeTestServer(t)
		request := httptest.NewRequest(http.MethodGet, "/v1/nodes/connect", nil)
		request.Header.Set("Authorization", "Bearer invalid-device-token")
		response := httptest.NewRecorder()

		server.agentDockNodeConnect(response, request)
		if response.Code != http.StatusUnauthorized || !strings.Contains(response.Body.String(), `"code":"INVALID_DEVICE_TOKEN"`) {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
	})

	t.Run("authentication backend failure", func(t *testing.T) {
		db, err := core.OpenSQLite(t.Context(), ":memory:", 1)
		if err != nil {
			t.Fatal(err)
		}
		authService := auth.NewService(db)
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		server := &Server{access: accessControl{auth: authService}, agentDockHub: agentdock.NewHub(nil)}
		request := httptest.NewRequest(http.MethodGet, "/v1/nodes/connect", nil)
		request.Header.Set("Authorization", "Bearer any-device-token")
		response := httptest.NewRecorder()

		server.agentDockNodeConnect(response, request)
		if response.Code != http.StatusInternalServerError || !strings.Contains(response.Body.String(), `"code":"AGENTDOCK_DEVICE_AUTH_FAILED"`) {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
	})
}

func TestDeviceTokenAccessesOnlyExplicitDeviceRoutes(t *testing.T) {
	server := newNodeTestServer(t)
	pairing, _ := server.agentDock.CreatePairingCode(t.Context())
	node, err := server.agentDock.Pair(t.Context(), agentdock.PairInput{Code: pairing.Code, DeviceID: "device_12345678", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := server.access.auth.IssueToken(t.Context(), core.Actor{Type: core.ActorDevice, ID: node.ID}, "device_token", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, "/v1/recall", nil)
	request.Header.Set("Authorization", "Bearer "+issued.Token)
	response := httptest.NewRecorder()
	server.withDeviceOrAPIAccess(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	})).ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("device route status=%d body=%s", response.Code, response.Body.String())
	}

	// 管理 API 仍使用普通 API/管理员认证，Device Token 不会被 withAPIAccess 接受。
	adminResponse := httptest.NewRecorder()
	server.access.withAPIAccess(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })).ServeHTTP(adminResponse, request)
	if adminResponse.Code != http.StatusUnauthorized {
		t.Fatalf("admin route status=%d, want 401", adminResponse.Code)
	}
}

func TestDeviceTokenRecallPreviewUsesRealStoreWithoutPersistence(t *testing.T) {
	server := newNodeTestServer(t)
	store, err := recall.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	server.store = store

	pairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := server.agentDock.Pair(t.Context(), agentdock.PairInput{Code: pairing.Code, DeviceID: "device_preview_12345678", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	issued, err := server.access.auth.IssueToken(t.Context(), core.Actor{Type: core.ActorDevice, ID: node.ID}, "device_token", nil, 0)
	if err != nil {
		t.Fatal(err)
	}

	handler := server.Handler()
	body := `{"path":"recall/docs/inbox/http-preview.md","content":"# Preview\n\nno persistence"}`
	unauthorized := httptest.NewRecorder()
	handler.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodPost, "/v1/recall/preview", strings.NewReader(body)))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized preview status=%d body=%s", unauthorized.Code, unauthorized.Body.String())
	}

	request := httptest.NewRequest(http.MethodPost, "/v1/recall/preview", strings.NewReader(body))
	request.Header.Set("Authorization", "Bearer "+issued.Token)
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("device preview status=%d body=%s", response.Code, response.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["dry_run"] != true || payload["path"] != "recall/docs/inbox/http-preview.md" {
		t.Fatalf("preview payload=%#v", payload)
	}
	if _, err := store.Read("recall/docs/inbox/http-preview.md"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("preview persisted Recall entry: %v", err)
	}
}

func TestNodeDisablePromotesConvergedToolContract(t *testing.T) {
	server := newNodeTestServer(t)
	server.publishedToolBridge = agentdock.NewPublishedToolBridge(server.agentDock, slog.Default())
	server.bindPublishedToolBridge()
	oldDescriptor, newDescriptor := nodeLifecycleTestDescriptors()
	oldNode := pairHTTPTestNode(t, server.agentDock, "device_disable_old", "DockMini", "1.8.3", oldDescriptor)
	newNode := pairHTTPTestNode(t, server.agentDock, "device_disable_new", "DockAir", "1.9.0", newDescriptor)
	server.registerNodeTools(oldNode, agentdock.Hello{Tools: []agentdock.ToolDescriptor{oldDescriptor}})
	server.registerNodeTools(newNode, agentdock.Hello{Tools: []agentdock.ToolDescriptor{newDescriptor}})

	request := httptest.NewRequest(http.MethodPatch, "/v1/runtime/nodes/"+oldNode.ID, strings.NewReader(`{"enabled":false}`))
	request.SetPathValue("nodeID", oldNode.ID)
	response := httptest.NewRecorder()
	server.agentDockNodeUpdate(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	newHash, _ := agentdock.ToolContractHash(newDescriptor)
	published, _ := server.publishedToolBridge.Published("exec_command")
	if published.ContractHash != newHash || len(published.AcceptedSemanticHashes) != 1 || published.AcceptedSemanticHashes[0] != newHash {
		t.Fatalf("disable did not promote remaining contract: %#v", published)
	}
}

func TestNodeEnableReconcileKeepsCanonicalToolsCentral(t *testing.T) {
	server := newNodeTestServer(t)
	server.publishedToolBridge = agentdock.NewPublishedToolBridge(server.agentDock, slog.Default())
	server.bindPublishedToolBridge()

	input, ok := mcpcontract.InputSchema(mcpcontract.ToolAgentDockContext)
	if !ok {
		t.Fatal("agentdock_context input contract is missing")
	}
	descriptor := agentdock.ToolDescriptor{
		Name:        mcpcontract.ToolAgentDockContext,
		InputSchema: input,
	}
	node := pairHTTPTestNode(t, server.agentDock, "device_canonical_reconcile", "DockMini", "1.9.0", descriptor)
	server.initializeMCPGateway()

	// 即使 enabled 没有变化，管理端 PATCH 仍会触发一次完整工具契约重算。
	request := httptest.NewRequest(http.MethodPatch, "/v1/runtime/nodes/"+node.ID, strings.NewReader(`{"enabled":true}`))
	request.SetPathValue("nodeID", node.ID)
	response := httptest.NewRecorder()
	server.agentDockNodeUpdate(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	contracts, err := server.agentDock.ListPublishedToolContracts(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(contracts) != 0 {
		t.Fatalf("node reconcile published canonical contracts: %#v", contracts)
	}

	clientTransport, serverTransport := mcpsdk.NewInMemoryTransports()
	serverSession, err := server.mcp.server.Connect(t.Context(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer serverSession.Close()
	client := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "nexusdock-test", Version: "1"}, nil)
	clientSession, err := client.Connect(t.Context(), clientTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer clientSession.Close()
	tools, err := clientSession.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range tools.Tools {
		if tool.Name != mcpcontract.ToolAgentDockContext {
			continue
		}
		properties := tool.InputSchema.(map[string]any)["properties"].(map[string]any)
		if _, hasNodeID := properties["node_id"]; hasNodeID {
			t.Fatalf("node reconcile replaced central agentdock_context: %#v", tool.InputSchema)
		}
		return
	}
	t.Fatal("agentdock_context is missing")
}

func TestNodeDeletePromotesConvergedToolContract(t *testing.T) {
	server := newNodeTestServer(t)
	server.publishedToolBridge = agentdock.NewPublishedToolBridge(server.agentDock, slog.Default())
	server.bindPublishedToolBridge()
	oldDescriptor, newDescriptor := nodeLifecycleTestDescriptors()
	oldNode := pairHTTPTestNode(t, server.agentDock, "device_delete_old", "DockMini", "1.8.3", oldDescriptor)
	newNode := pairHTTPTestNode(t, server.agentDock, "device_delete_new", "DockAir", "1.9.0", newDescriptor)
	server.registerNodeTools(oldNode, agentdock.Hello{Tools: []agentdock.ToolDescriptor{oldDescriptor}})
	server.registerNodeTools(newNode, agentdock.Hello{Tools: []agentdock.ToolDescriptor{newDescriptor}})

	request := httptest.NewRequest(http.MethodDelete, "/v1/runtime/nodes/"+oldNode.ID, nil)
	request.SetPathValue("nodeID", oldNode.ID)
	response := httptest.NewRecorder()
	server.agentDockNodeDelete(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	newHash, _ := agentdock.ToolContractHash(newDescriptor)
	published, _ := server.publishedToolBridge.Published("exec_command")
	if published.ContractHash != newHash || len(published.AcceptedSemanticHashes) != 1 || published.AcceptedSemanticHashes[0] != newHash {
		t.Fatalf("delete did not promote remaining contract: %#v", published)
	}
}

func TestNodeDeleteRetiresLastPublishedTool(t *testing.T) {
	server := newNodeTestServer(t)
	server.publishedToolBridge = agentdock.NewPublishedToolBridge(server.agentDock, slog.Default())
	server.bindPublishedToolBridge()
	descriptor := agentdock.ToolDescriptor{
		Name:        "browser_act",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
	}
	node := pairHTTPTestNode(t, server.agentDock, "device_delete_last", "DockMini", "1.9.0", descriptor)
	server.registerNodeTools(node, agentdock.Hello{Tools: []agentdock.ToolDescriptor{descriptor}})

	request := httptest.NewRequest(http.MethodDelete, "/v1/runtime/nodes/"+node.ID, nil)
	request.SetPathValue("nodeID", node.ID)
	response := httptest.NewRecorder()
	server.agentDockNodeDelete(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if _, ok := server.publishedToolBridge.Published("browser_act"); ok {
		t.Fatal("last deleted provider should retire browser_act")
	}
	contracts, err := server.agentDock.ListPublishedToolContracts(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(contracts) != 0 {
		t.Fatalf("published contracts after last provider delete = %#v", contracts)
	}
}

func nodeLifecycleTestDescriptors() (agentdock.ToolDescriptor, agentdock.ToolDescriptor) {
	oldDescriptor := agentdock.ToolDescriptor{
		Name: "exec_command",
		InputSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"timeout": map[string]any{"type": "integer"}},
		},
	}
	newDescriptor := agentdock.ToolDescriptor{
		Name: "exec_command",
		InputSchema: map[string]any{
			"type":       "object",
			"properties": map[string]any{"timeout": map[string]any{"type": "number"}},
		},
	}
	return oldDescriptor, newDescriptor
}

func TestPairingEndpointRateLimitsBruteForceAttempts(t *testing.T) {
	server := newNodeTestServer(t)
	server.access.trustedProxies = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")}
	now := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	server.pairingLimiter.now = func() time.Time { return now }

	pairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	wrongCode := "000000"
	if pairing.Code == wrongCode {
		wrongCode = "999999"
	}

	sendPair := func(remoteAddr, xff, code, deviceID string) *httptest.ResponseRecorder {
		body := `{"code":"` + code + `","device_id":"` + deviceID + `","name":"DockMini"}`
		req := httptest.NewRequest(http.MethodPost, "/v1/nodes/pair", strings.NewReader(body))
		req.RemoteAddr = remoteAddr
		if xff != "" {
			req.Header.Set("X-Forwarded-For", xff)
		}
		rec := httptest.NewRecorder()
		server.agentDockNodePair(rec, req)
		return rec
	}

	// 同一来源 IP 前 4 次错误返回 401，第 5 次触发 429 并返回 Retry-After。
	for attempt := 1; attempt <= pairingIPFailureLimit-1; attempt++ {
		rec := sendPair("10.0.0.1:4321", "203.0.113.10", wrongCode, "device_attacker_1")
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Body.String(), `"code":"AGENTDOCK_PAIRING_CODE_INVALID"`) {
			t.Fatalf("attempt %d status=%d body=%s, want 401", attempt, rec.Code, rec.Body.String())
		}
	}
	limited := sendPair("10.0.0.1:4321", "203.0.113.10", wrongCode, "device_attacker_1")
	if limited.Code != http.StatusTooManyRequests || !strings.Contains(limited.Body.String(), `"code":"AGENTDOCK_PAIRING_RATE_LIMITED"`) {
		t.Fatalf("5th failure status=%d body=%s, want 429", limited.Code, limited.Body.String())
	}
	retryAfter, err := strconv.Atoi(limited.Header().Get("Retry-After"))
	if err != nil || retryAfter <= 0 {
		t.Fatalf("invalid Retry-After header: %q (err=%v)", limited.Header().Get("Retry-After"), err)
	}

	// 冷却期内即使提供正确配对码，该 IP 也仍被拦截。
	blockedValid := sendPair("10.0.0.1:4321", "203.0.113.10", pairing.Code, "device_attacker_1")
	if blockedValid.Code != http.StatusTooManyRequests {
		t.Fatalf("cooldown request with valid code status=%d body=%s, want 429", blockedValid.Code, blockedValid.Body.String())
	}

	// 非可信代理直连伪造 X-Forwarded-For 无法绕过限流：203.0.113.10 与同 /24 段共享计数。
	spoofed := sendPair("203.0.113.25:5555", "198.51.100.77", pairing.Code, "device_spoofed")
	if spoofed.Code != http.StatusTooManyRequests {
		t.Fatalf("untrusted XFF spoof status=%d body=%s, want 429", spoofed.Code, spoofed.Body.String())
	}

	// 另一正常来源 IP 仍可正常配对，不会受第一个异常 IP 影响。
	legit := sendPair("10.0.0.1:4321", "198.51.100.20", pairing.Code, "device_legit_user")
	if legit.Code != http.StatusCreated {
		t.Fatalf("legitimate IP status=%d body=%s, want 201", legit.Code, legit.Body.String())
	}
}

func TestPairingEndpointGlobalRateLimitStopsDistributedBruteForce(t *testing.T) {
	server := newNodeTestServer(t)
	now := time.Date(2026, 6, 1, 13, 0, 0, 0, time.UTC)
	server.pairingLimiter.now = func() time.Time { return now }

	pairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	wrongCode := "000000"
	if pairing.Code == wrongCode {
		wrongCode = "999999"
	}

	// 模拟分布式多 IP（各自仅失败 1 次）触发全局失败阈值。
	for i := 1; i <= pairingGlobalFailureLimit; i++ {
		body := `{"code":"` + wrongCode + `","device_id":"device_dist_attack","name":"Bot"}`
		req := httptest.NewRequest(http.MethodPost, "/v1/nodes/pair", strings.NewReader(body))
		req.RemoteAddr = "198.51." + strconv.Itoa(i) + ".10:4000"
		rec := httptest.NewRecorder()
		server.agentDockNodePair(rec, req)
		if i < pairingGlobalFailureLimit && rec.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d status=%d body=%s, want 401", i, rec.Code, rec.Body.String())
		}
		if i == pairingGlobalFailureLimit {
			if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
				t.Fatalf("global threshold status=%d retry-after=%q body=%s, want 429", rec.Code, rec.Header().Get("Retry-After"), rec.Body.String())
			}
		}
	}

	// 冷却期内全新 IP 也被全局限流拦截。
	blocked := httptest.NewRequest(http.MethodPost, "/v1/nodes/pair", strings.NewReader(`{"code":"`+pairing.Code+`","device_id":"device_fresh_ip","name":"Fresh"}`))
	blocked.RemoteAddr = "203.0.113.99:4000"
	blockedRec := httptest.NewRecorder()
	server.agentDockNodePair(blockedRec, blocked)
	if blockedRec.Code != http.StatusTooManyRequests {
		t.Fatalf("globally rate-limited request status=%d body=%s, want 429", blockedRec.Code, blockedRec.Body.String())
	}

	// 冷却窗口结束后恢复正常配对。
	now = now.Add(pairingRateLimitCooldown + time.Second)
	// 重新生成有效配对码（旧码经过 10 分钟冷却也已过期）。
	freshPairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	recovered := httptest.NewRequest(http.MethodPost, "/v1/nodes/pair", strings.NewReader(`{"code":"`+freshPairing.Code+`","device_id":"device_recovered","name":"Recovered"}`))
	recovered.RemoteAddr = "203.0.113.99:4000"
	recoveredRec := httptest.NewRecorder()
	server.agentDockNodePair(recoveredRec, recovered)
	if recoveredRec.Code != http.StatusCreated {
		t.Fatalf("post-cooldown pairing status=%d body=%s, want 201", recoveredRec.Code, recoveredRec.Body.String())
	}
}

func TestNodeListExposesBridgeCapabilitiesAndRejectsPhoneRuntimeEndpoints(t *testing.T) {
	server := newNodeTestServer(t)
	pairing, err := server.agentDock.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	phoneNode, err := server.agentDock.Pair(t.Context(), agentdock.PairInput{
		Code:     pairing.Code,
		DeviceID: "device_android_ui_test",
		Name:     "PixelPhone",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := server.agentDock.UpdateHello(t.Context(), phoneNode.ID, agentdock.Hello{
		DeviceID:        phoneNode.DeviceID,
		Version:         "0.2.0",
		ProtocolVersion: agentdock.ConnectionProtocolVersion,
		OS:              "android",
		Arch:            "arm64-v8a",
		Capabilities:    []string{"phone_screenshot"},
		BridgeCapabilities: []string{
			protocol.CapabilitiesNegotiationCapability,
			protocol.ArtifactReadCapability,
		},
		UIResources: []agentdock.UIResourceCapability{},
	}); err != nil {
		t.Fatal(err)
	}

	listResp := httptest.NewRecorder()
	server.agentDockNodeList(listResp, httptest.NewRequest(http.MethodGet, "/v1/runtime/nodes", nil))
	if listResp.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listResp.Code, listResp.Body.String())
	}
	var listPayload struct {
		OK    bool             `json:"ok"`
		Nodes []agentdock.Node `json:"nodes"`
	}
	if err := json.Unmarshal(listResp.Body.Bytes(), &listPayload); err != nil {
		t.Fatalf("decode node list: %v", err)
	}
	if len(listPayload.Nodes) != 1 {
		t.Fatalf("nodes = %#v, want 1 node", listPayload.Nodes)
	}
	got := listPayload.Nodes[0]
	if got.OS != "android" || len(got.BridgeCapabilities) != 2 {
		t.Fatalf("node = %#v, want android with 2 bridge capabilities", got)
	}

	// 手机节点（即使离线）访问桌面 Runtime 路由应统一返回 501 + AGENTDOCK_RUNTIME_UNAVAILABLE。
	for _, route := range []string{
		"/v1/runtime/nodes/" + phoneNode.ID + "/overview",
		"/v1/runtime/nodes/" + phoneNode.ID + "/plugins",
		"/v1/runtime/nodes/" + phoneNode.ID + "/tasks",
		"/v1/runtime/nodes/" + phoneNode.ID + "/skills",
		"/v1/runtime/nodes/" + phoneNode.ID + "/mcp",
		"/v1/runtime/nodes/" + phoneNode.ID + "/diagnostics",
	} {
		req := httptest.NewRequest(http.MethodGet, route, nil)
		req.SetPathValue("nodeID", phoneNode.ID)
		rec := httptest.NewRecorder()
		switch {
		case strings.HasSuffix(route, "/overview"):
			server.runtimeOverview(rec, req)
		case strings.HasSuffix(route, "/plugins"):
			server.runtimePlugins(rec, req)
		case strings.HasSuffix(route, "/tasks"):
			server.runtimeTasks(rec, req)
		case strings.HasSuffix(route, "/skills"):
			server.runtimeSkills(rec, req)
		case strings.HasSuffix(route, "/mcp"):
			server.runtimeMCPServers(rec, req)
		case strings.HasSuffix(route, "/diagnostics"):
			server.runtimeDiagnostics(rec, req)
		}
		if rec.Code != http.StatusNotImplemented || !strings.Contains(rec.Body.String(), `"code":"AGENTDOCK_RUNTIME_UNAVAILABLE"`) {
			t.Fatalf("%s status=%d body=%s, want 501 AGENTDOCK_RUNTIME_UNAVAILABLE", route, rec.Code, rec.Body.String())
		}
	}
}
