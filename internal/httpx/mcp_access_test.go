package httpx

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/gorilla/websocket"
	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/nexusdock/internal/agentdock"
	"github.com/uvwt/nexusdock/internal/auth"
	"github.com/uvwt/nexusdock/internal/config"
	"github.com/uvwt/nexusdock/internal/core"
	"github.com/uvwt/nexusdock/internal/recall"
	"github.com/uvwt/nexusdock/internal/settings"
)

type recordedNodeToolCall struct {
	Tool      string
	Arguments map[string]any
}

type mcpAccessTestEnv struct {
	server      *Server
	handler     http.Handler
	authService *auth.Service
	node        agentdock.Node
	mu          sync.Mutex
	nodeCalls   []recordedNodeToolCall
}

func (e *mcpAccessTestEnv) recordNodeCall(tool string, args map[string]any) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.nodeCalls = append(e.nodeCalls, recordedNodeToolCall{Tool: tool, Arguments: args})
}

func (e *mcpAccessTestEnv) calledNodeTools() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	names := make([]string, 0, len(e.nodeCalls))
	for _, call := range e.nodeCalls {
		names = append(names, call.Tool)
	}
	return names
}

func (e *mcpAccessTestEnv) resetNodeCalls() {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.nodeCalls = nil
}

func newMCPAccessTestEnv(t *testing.T) *mcpAccessTestEnv {
	t.Helper()
	db, err := core.OpenSQLite(t.Context(), ":memory:", 1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := core.EnsureSchema(t.Context(), db); err != nil {
		t.Fatal(err)
	}
	authService := auth.NewService(db)
	if err := authService.InitializeAdmin(t.Context(), "owner", "correct horse battery staple"); err != nil {
		t.Fatal(err)
	}
	mcpTokenStore, err := auth.NewMCPTokenStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	mcpSettingsStore, err := settings.NewMCPStore(db)
	if err != nil {
		t.Fatal(err)
	}
	recallStore, err := recall.NewStore(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := recallStore.Write(recall.WriteRequest{
		Path:      "profile.md",
		Content:   "# Notes\n\nMCP access levels smoke record.\n",
		Confirmed: true,
	}); err != nil {
		t.Fatal(err)
	}
	workflowRegistry := newTestWorkflowRegistry(t.TempDir())
	nodeStore, err := agentdock.NewStore(db, "")
	if err != nil {
		t.Fatal(err)
	}
	hub := agentdock.NewHub(nodeStore)
	bridge := agentdock.NewPublishedToolBridge(nodeStore, slog.Default())

	descriptors := []agentdock.ToolDescriptor{
		simpleNodeToolDescriptor("workspace_context"),
		simpleNodeToolDescriptor("read_file"),
		simpleNodeToolDescriptor("list_dir"),
		simpleNodeToolDescriptor("search_text"),
		simpleNodeToolDescriptor("session_observe"),
		simpleNodeToolDescriptor("view_image"),
		simpleNodeToolDescriptor("mcp_tool_search"),
		simpleNodeToolDescriptor("mcp_tool_inspect"),
		simpleNodeToolDescriptor("node_tool_search"),
		simpleNodeToolDescriptor("task_manage"),
		simpleNodeToolDescriptor("exec_command"),
		simpleNodeToolDescriptor("file_edit"),
		simpleNodeToolDescriptor("file_publish"),
		simpleNodeToolDescriptor("session_act"),
		simpleNodeToolDescriptor("node_tool_call"),
		simpleNodeToolDescriptor("mcp_tool_call"),
		simpleNodeToolDescriptor("browser_session"),
		simpleNodeToolDescriptor("acp_session"),
		simpleNodeToolDescriptor("skill_manage"),
		simpleNodeToolDescriptor("plugin_manage"),
		simpleNodeToolDescriptor("mcp_manage"),
		simpleNodeToolDescriptor("task_create"),
		simpleNodeToolDescriptor("evolve"),
		simpleNodeToolDescriptor("unknown_tool"),
	}
	capabilities := make([]string, 0, len(descriptors))
	for _, descriptor := range descriptors {
		capabilities = append(capabilities, descriptor.Name)
	}
	pairing, err := nodeStore.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := nodeStore.Pair(t.Context(), agentdock.PairInput{
		Code:     pairing.Code,
		DeviceID: "device_access_test",
		Name:     "TianYiTest",
	})
	if err != nil {
		t.Fatal(err)
	}
	node, err = nodeStore.UpdateHello(t.Context(), node.ID, agentdock.Hello{
		DeviceID:        node.DeviceID,
		Version:         "2.1.0",
		ProtocolVersion: agentdock.ConnectionProtocolVersion,
		Capabilities:    capabilities,
		Tools:           descriptors,
		UIResources:     []agentdock.UIResourceCapability{},
	})
	if err != nil {
		t.Fatal(err)
	}

	server := NewServer(
		config.Config{},
		recallStore,
		slog.Default(),
		WithSystemDatabase(db),
		WithWebAuthentication(authService),
		WithMCPTokenStore(mcpTokenStore),
		WithMCPSettings(mcpSettingsStore),
		WithWorkflowRegistry(workflowRegistry),
		WithAgentDockNodes(nodeStore, hub),
		WithPublishedToolBridge(bridge),
	)

	env := &mcpAccessTestEnv{
		server:      server,
		handler:     server.Handler(),
		authService: authService,
		node:        node,
	}

	connected := make(chan struct{})
	wsServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := hub.Accept(w, r, node.ID, ""); err != nil {
			t.Errorf("accept fake node: %v", err)
			return
		}
		close(connected)
	}))
	t.Cleanup(wsServer.Close)

	socket, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(wsServer.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = socket.Close() })

	if err := socket.WriteJSON(protocol.Message{
		Type:            protocol.MessageNodeHello,
		ProtocolVersion: agentdock.ConnectionProtocolVersion,
		Hello: &protocol.Hello{
			DeviceID:        node.DeviceID,
			Version:         node.Version,
			ProtocolVersion: agentdock.ConnectionProtocolVersion,
			Capabilities:    capabilities,
			Tools:           descriptors,
			UIResources:     []protocol.UIResourceCapability{},
		},
	}); err != nil {
		t.Fatal(err)
	}
	var ready protocol.Message
	if err := socket.ReadJSON(&ready); err != nil || ready.Type != protocol.MessageNodeReady {
		t.Fatalf("node ready=%#v err=%v", ready, err)
	}
	<-connected

	go func() {
		for {
			var invoke protocol.Message
			if err := socket.ReadJSON(&invoke); err != nil {
				return
			}
			if invoke.Operation != protocol.OperationToolCall {
				continue
			}
			var call struct {
				Tool      string         `json:"tool"`
				Arguments map[string]any `json:"arguments"`
			}
			_ = json.Unmarshal(invoke.Arguments, &call)
			env.recordNodeCall(call.Tool, call.Arguments)
			result, _ := json.Marshal(map[string]any{
				"isError":           false,
				"structuredContent": map[string]any{"ok": true, "tool": call.Tool},
				"content":           []map[string]any{{"type": "text", "text": "ok:" + call.Tool}},
			})
			_ = socket.WriteJSON(protocol.Message{
				Type:      protocol.MessageToolResult,
				RequestID: invoke.RequestID,
				Result:    result,
			})
		}
	}()

	return env
}

func simpleNodeToolDescriptor(name string) agentdock.ToolDescriptor {
	return agentdock.ToolDescriptor{
		Name: name,
		InputSchema: map[string]any{
			"type":                 "object",
			"additionalProperties": true,
			"properties": map[string]any{
				"action": map[string]any{"type": "string"},
				"path":   map[string]any{"type": "string"},
				"cmd":    map[string]any{"type": "string"},
			},
		},
	}
}

func postMCPRequest(t *testing.T, handler http.Handler, bearerToken, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "https://nexus.example/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if bearerToken != "" {
		req.Header.Set("Authorization", "Bearer "+bearerToken)
	}
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	return res
}

func listMCPToolNames(t *testing.T, handler http.Handler, bearerToken string) []string {
	t.Helper()
	res := postMCPRequest(t, handler, bearerToken, `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`)
	if res.Code != http.StatusOK {
		t.Fatalf("tools/list status=%d body=%s", res.Code, res.Body.String())
	}
	var envelope struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode tools/list: %v body=%s", err, res.Body.String())
	}
	if envelope.Error != nil {
		t.Fatalf("tools/list error: %+v", envelope.Error)
	}
	names := make([]string, 0, len(envelope.Result.Tools))
	for _, tool := range envelope.Result.Tools {
		names = append(names, tool.Name)
	}
	return names
}

func callMCPToolHTTP(t *testing.T, handler http.Handler, bearerToken, name string, args map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	payload, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      name,
			"arguments": args,
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return postMCPRequest(t, handler, bearerToken, string(payload))
}

func TestReadonlyAndFullMCPToolListAndCallEnforcementEndToEnd(t *testing.T) {
	env := newMCPAccessTestEnv(t)
	fullToken := env.server.access.mcpToken.Token()
	readOnlyToken := env.server.access.mcpToken.ReadOnlyToken()

	// 1. tools/list 对比：full 保留全部工具，readonly 严格按白名单过滤。
	fullTools := listMCPToolNames(t, env.handler, fullToken)
	readOnlyTools := listMCPToolNames(t, env.handler, readOnlyToken)

	for _, mustHaveInFull := range []string{
		"exec_command", "file_edit", "recall_write", "recall_maintain",
		"read_file", "workflow_template_manage", "task_manage",
	} {
		if !slices.Contains(fullTools, mustHaveInFull) {
			t.Fatalf("full tools/list missing %s: %v", mustHaveInFull, fullTools)
		}
	}

	wantVisibleReadOnly := []string{
		"agentdock_context", "recall_search", "recall_read", "workflow_template_manage",
		"workspace_context", "read_file", "list_dir", "search_text",
		"session_observe", "view_image", "mcp_tool_search", "mcp_tool_inspect",
		"node_tool_search", "task_manage",
	}
	for _, name := range wantVisibleReadOnly {
		if !slices.Contains(readOnlyTools, name) {
			t.Fatalf("readonly tools/list hid expected tool %s: %v", name, readOnlyTools)
		}
	}
	mustHideReadOnly := []string{
		"exec_command", "file_edit", "file_publish", "session_act",
		"node_tool_call", "mcp_tool_call", "browser_session", "acp_session",
		"skill_manage", "plugin_manage", "mcp_manage", "task_create",
		"evolve", "recall_write", "recall_maintain", "unknown_tool",
	}
	for _, name := range mustHideReadOnly {
		if slices.Contains(readOnlyTools, name) {
			t.Fatalf("readonly tools/list leaked write/unknown tool %s: %v", name, readOnlyTools)
		}
	}

	// 2. readonly 硬调写工具与写 action 全部在服务端拒绝，且绝不触发远端节点调用。
	deniedCalls := []struct {
		name string
		args map[string]any
	}{
		{name: "exec_command", args: map[string]any{"node_id": env.node.ID, "cmd": "whoami"}},
		{name: "file_edit", args: map[string]any{"node_id": env.node.ID, "action": "replace"}},
		{name: "node_tool_call", args: map[string]any{"node_id": env.node.ID}},
		{name: "mcp_tool_call", args: map[string]any{"node_id": env.node.ID}},
		{name: "recall_write", args: map[string]any{"target": "doc", "action": "create", "path": "x.md"}},
		{name: "workflow_template_manage", args: map[string]any{"action": "publish"}},
		{name: "workflow_template_manage", args: map[string]any{"action": "delete", "template_id": "t1"}},
		{name: "task_manage", args: map[string]any{"node_id": env.node.ID, "action": "create"}},
		{name: "task_manage", args: map[string]any{"node_id": env.node.ID, "action": "checkpoint"}},
		{name: "unknown_tool", args: map[string]any{"node_id": env.node.ID}},
	}
	for _, tc := range deniedCalls {
		res := callMCPToolHTTP(t, env.handler, readOnlyToken, tc.name, tc.args)
		if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), mcpPermissionDenied) {
			t.Fatalf("readonly call %s args=%v was not denied: status=%d body=%s", tc.name, tc.args, res.Code, res.Body.String())
		}
	}
	if called := env.calledNodeTools(); len(called) != 0 {
		t.Fatalf("denied readonly calls unexpectedly invoked remote node: %v", called)
	}

	// 3. readonly 允许的中央和节点只读工具正常放行。
	allowedCalls := []struct {
		name string
		args map[string]any
	}{
		{name: "read_file", args: map[string]any{"node_id": env.node.ID, "path": "README.md"}},
		{name: "recall_search", args: map[string]any{"query": "smoke"}},
		{name: "workflow_template_manage", args: map[string]any{"action": "list"}},
		{name: "task_manage", args: map[string]any{"node_id": env.node.ID, "action": "get"}},
	}
	for _, tc := range allowedCalls {
		res := callMCPToolHTTP(t, env.handler, readOnlyToken, tc.name, tc.args)
		if res.Code != http.StatusOK || strings.Contains(res.Body.String(), mcpPermissionDenied) {
			t.Fatalf("readonly allowed call %s failed: status=%d body=%s", tc.name, res.Code, res.Body.String())
		}
	}
	if called := env.calledNodeTools(); !slices.Equal(called, []string{"read_file", "task_manage"}) {
		t.Fatalf("expected node calls [read_file task_manage], got %v", called)
	}

	// 4. full Token 调用 exec_command 正常放行到达节点。
	env.resetNodeCalls()
	fullRes := callMCPToolHTTP(t, env.handler, fullToken, "exec_command", map[string]any{"node_id": env.node.ID, "cmd": "echo ok"})
	if fullRes.Code != http.StatusOK || strings.Contains(fullRes.Body.String(), mcpPermissionDenied) {
		t.Fatalf("full call exec_command failed: status=%d body=%s", fullRes.Code, fullRes.Body.String())
	}
	if called := env.calledNodeTools(); !slices.Equal(called, []string{"exec_command"}) {
		t.Fatalf("full exec_command did not reach node: %v", called)
	}
}

func TestOAuthReadonlyFlowRefreshAndLiveGrantAccessSwitch(t *testing.T) {
	env := newMCPAccessTestEnv(t)
	login, err := env.authService.Login(t.Context(), "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: login.Token}

	// 1. 动态注册客户端并拉取 OAuth 授权确认页（验证两档单选按钮存在）。
	registerReq := httptest.NewRequest(http.MethodPost, "https://nexus.example/register", strings.NewReader(
		`{"client_name":"Claude Desktop","redirect_uris":["https://client.example/callback"],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"}`,
	))
	registerReq.Header.Set("Content-Type", "application/json")
	registerRes := httptest.NewRecorder()
	env.handler.ServeHTTP(registerRes, registerReq)
	if registerRes.Code != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", registerRes.Code, registerRes.Body.String())
	}
	var registered struct {
		ClientID string `json:"client_id"`
	}
	if err := json.Unmarshal(registerRes.Body.Bytes(), &registered); err != nil {
		t.Fatal(err)
	}

	verifier := "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG"
	digest := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(digest[:])
	authorizeQuery := url.Values{
		"response_type":         {"code"},
		"client_id":             {registered.ClientID},
		"redirect_uri":          {"https://client.example/callback"},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"resource":              {"https://nexus.example/mcp"},
		"scope":                 {"mcp"},
		"state":                 {"st-1"},
	}

	pageReq := httptest.NewRequest(http.MethodGet, "https://nexus.example/oauth/authorize?"+authorizeQuery.Encode(), nil)
	pageReq.Header.Set("Accept-Language", "zh-CN")
	pageReq.AddCookie(cookie)
	pageRes := httptest.NewRecorder()
	env.handler.ServeHTTP(pageRes, pageReq)
	if pageRes.Code != http.StatusOK || !strings.Contains(pageRes.Body.String(), `value="readonly"`) || !strings.Contains(pageRes.Body.String(), "权限档位") {
		t.Fatalf("authorize page missing access level options: status=%d body=%s", pageRes.Code, pageRes.Body.String())
	}

	// 2. 管理员选择 readonly 档位批准授权。
	form := url.Values{}
	for key, values := range authorizeQuery {
		form[key] = values
	}
	form.Set("csrf_token", login.Session.CSRFToken)
	form.Set("decision", "allow")
	form.Set("access_level", auth.MCPAccessReadOnly)
	approveReq := httptest.NewRequest(http.MethodPost, "https://nexus.example/oauth/authorize", strings.NewReader(form.Encode()))
	approveReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	approveReq.Header.Set("Origin", "https://nexus.example")
	approveReq.AddCookie(cookie)
	approveRes := httptest.NewRecorder()
	env.handler.ServeHTTP(approveRes, approveReq)
	if approveRes.Code != http.StatusFound {
		t.Fatalf("approve status=%d body=%s", approveRes.Code, approveRes.Body.String())
	}
	callbackURL, err := url.Parse(approveRes.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	authCode := callbackURL.Query().Get("code")
	if authCode == "" {
		t.Fatalf("missing code in redirect: %s", approveRes.Header().Get("Location"))
	}

	// 3. 换取 Token 并刷新一次，验证刷新后依然保持 readonly。
	tokenPair := exchangeOAuthForm(t, env.handler, url.Values{
		"grant_type":    {"authorization_code"},
		"client_id":     {registered.ClientID},
		"code":          {authCode},
		"redirect_uri":  {"https://client.example/callback"},
		"code_verifier": {verifier},
		"resource":      {"https://nexus.example/mcp"},
	})
	refreshedPair := exchangeOAuthForm(t, env.handler, url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {registered.ClientID},
		"refresh_token": {tokenPair.RefreshToken},
		"resource":      {"https://nexus.example/mcp"},
	})

	if tools := listMCPToolNames(t, env.handler, refreshedPair.AccessToken); slices.Contains(tools, "exec_command") {
		t.Fatalf("refreshed readonly OAuth token saw exec_command: %v", tools)
	}
	deniedRes := callMCPToolHTTP(t, env.handler, refreshedPair.AccessToken, "exec_command", map[string]any{"node_id": env.node.ID, "cmd": "id"})
	if !strings.Contains(deniedRes.Body.String(), mcpPermissionDenied) {
		t.Fatalf("refreshed readonly OAuth token was not denied exec_command: %s", deniedRes.Body.String())
	}

	// 4. 控制台读取 Grant 列表并在线切换为 full，现有 Token 立刻升级且无需重新授权。
	listReq := httptest.NewRequest(http.MethodGet, "https://nexus.example/v1/settings/mcp-grants", nil)
	listReq.AddCookie(cookie)
	listRes := httptest.NewRecorder()
	env.handler.ServeHTTP(listRes, listReq)
	if listRes.Code != http.StatusOK {
		t.Fatalf("list grants status=%d body=%s", listRes.Code, listRes.Body.String())
	}
	var grantsBody mcpGrantsResponse
	if err := json.Unmarshal(listRes.Body.Bytes(), &grantsBody); err != nil {
		t.Fatal(err)
	}
	if len(grantsBody.Grants) != 1 || grantsBody.Grants[0].AccessLevel != auth.MCPAccessReadOnly || grantsBody.Grants[0].ClientName != "Claude Desktop" {
		t.Fatalf("unexpected grants response: %+v", grantsBody)
	}
	grantID := grantsBody.Grants[0].ID

	updateReq := httptest.NewRequest(http.MethodPut, "https://nexus.example/v1/settings/mcp-grants/"+grantID, strings.NewReader(`{"access_level":"full"}`))
	updateReq.Header.Set("Content-Type", "application/json")
	updateReq.Header.Set("Origin", "https://nexus.example")
	updateReq.Header.Set("X-CSRF-Token", login.Session.CSRFToken)
	updateReq.AddCookie(cookie)
	updateRes := httptest.NewRecorder()
	env.handler.ServeHTTP(updateRes, updateReq)
	if updateRes.Code != http.StatusOK {
		t.Fatalf("update grant status=%d body=%s", updateRes.Code, updateRes.Body.String())
	}

	if tools := listMCPToolNames(t, env.handler, refreshedPair.AccessToken); !slices.Contains(tools, "exec_command") {
		t.Fatalf("upgraded OAuth token still missing exec_command: %v", tools)
	}
	env.resetNodeCalls()
	allowedRes := callMCPToolHTTP(t, env.handler, refreshedPair.AccessToken, "exec_command", map[string]any{"node_id": env.node.ID, "cmd": "id"})
	if allowedRes.Code != http.StatusOK || strings.Contains(allowedRes.Body.String(), mcpPermissionDenied) {
		t.Fatalf("upgraded OAuth token exec_command failed: status=%d body=%s", allowedRes.Code, allowedRes.Body.String())
	}
	if called := env.calledNodeTools(); !slices.Equal(called, []string{"exec_command"}) {
		t.Fatalf("upgraded OAuth token exec_command did not reach node: %v", called)
	}

	// 5. 撤销该 Grant 后，现有 Token 立刻返回 401。
	revokeReq := httptest.NewRequest(http.MethodDelete, "https://nexus.example/v1/settings/mcp-grants/"+grantID, nil)
	revokeReq.Header.Set("Origin", "https://nexus.example")
	revokeReq.Header.Set("X-CSRF-Token", login.Session.CSRFToken)
	revokeReq.AddCookie(cookie)
	revokeRes := httptest.NewRecorder()
	env.handler.ServeHTTP(revokeRes, revokeReq)
	if revokeRes.Code != http.StatusOK {
		t.Fatalf("revoke grant status=%d body=%s", revokeRes.Code, revokeRes.Body.String())
	}
	afterRevoke := postMCPRequest(t, env.handler, refreshedPair.AccessToken, `{"jsonrpc":"2.0","id":9,"method":"tools/list","params":{}}`)
	if afterRevoke.Code != http.StatusUnauthorized {
		t.Fatalf("revoked OAuth token status=%d want=401 body=%s", afterRevoke.Code, afterRevoke.Body.String())
	}
}

func TestStaticReadonlyTokenIndependentResetAndIsolation(t *testing.T) {
	env := newMCPAccessTestEnv(t)
	login, err := env.authService.Login(t.Context(), "owner", "correct horse battery staple", "192.0.2.0/24", "test", false)
	if err != nil {
		t.Fatal(err)
	}
	cookie := &http.Cookie{Name: sessionCookieName, Value: login.Token}

	oldFull := env.server.access.mcpToken.Token()
	oldReadOnly := env.server.access.mcpToken.ReadOnlyToken()

	// 读取 /v1/settings/mcp 必须同时返回两份独立 Token。
	settingsReq := httptest.NewRequest(http.MethodGet, "https://nexus.example/v1/settings/mcp", nil)
	settingsReq.AddCookie(cookie)
	settingsRes := httptest.NewRecorder()
	env.handler.ServeHTTP(settingsRes, settingsReq)
	if settingsRes.Code != http.StatusOK {
		t.Fatalf("get settings status=%d body=%s", settingsRes.Code, settingsRes.Body.String())
	}
	var settingsBody mcpSettingsResponse
	if err := json.Unmarshal(settingsRes.Body.Bytes(), &settingsBody); err != nil {
		t.Fatal(err)
	}
	if settingsBody.Token != oldFull || settingsBody.ReadOnlyToken != oldReadOnly || oldFull == oldReadOnly {
		t.Fatalf("unexpected settings tokens: %+v", settingsBody)
	}

	// 单独重置只读 Token：旧只读失效、新只读保持 readonly、完全访问 Token 不受影响。
	resetReq := httptest.NewRequest(http.MethodPost, "https://nexus.example/v1/settings/mcp-readonly-token/reset", nil)
	resetReq.Header.Set("Origin", "https://nexus.example")
	resetReq.Header.Set("X-CSRF-Token", login.Session.CSRFToken)
	resetReq.AddCookie(cookie)
	resetRes := httptest.NewRecorder()
	env.handler.ServeHTTP(resetRes, resetReq)
	if resetRes.Code != http.StatusOK {
		t.Fatalf("reset readonly token status=%d body=%s", resetRes.Code, resetRes.Body.String())
	}
	var resetBody mcpAccessTokenResponse
	if err := json.Unmarshal(resetRes.Body.Bytes(), &resetBody); err != nil {
		t.Fatal(err)
	}
	if !resetBody.OK || resetBody.AccessLevel != auth.MCPAccessReadOnly || resetBody.Token == "" || resetBody.Token == oldReadOnly || resetBody.ReadOnlyToken != resetBody.Token {
		t.Fatalf("unexpected readonly reset response: %+v", resetBody)
	}

	if oldRes := postMCPRequest(t, env.handler, oldReadOnly, `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`); oldRes.Code != http.StatusUnauthorized {
		t.Fatalf("old readonly token remained valid: status=%d", oldRes.Code)
	}
	if tools := listMCPToolNames(t, env.handler, resetBody.Token); slices.Contains(tools, "exec_command") || !slices.Contains(tools, "read_file") {
		t.Fatalf("new readonly token tools=%v", tools)
	}
	if tools := listMCPToolNames(t, env.handler, oldFull); !slices.Contains(tools, "exec_command") {
		t.Fatalf("full token was affected by readonly reset: tools=%v", tools)
	}
}

type oauthTokenResponse struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

func exchangeOAuthForm(t *testing.T, handler http.Handler, form url.Values) oauthTokenResponse {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "https://nexus.example/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res := httptest.NewRecorder()
	handler.ServeHTTP(res, req)
	if res.Code != http.StatusOK {
		body, _ := io.ReadAll(res.Body)
		t.Fatalf("oauth/token status=%d body=%s", res.Code, string(body))
	}
	var parsed oauthTokenResponse
	if err := json.Unmarshal(res.Body.Bytes(), &parsed); err != nil || parsed.AccessToken == "" {
		t.Fatalf("decode oauth/token: %v body=%s", err, res.Body.String())
	}
	return parsed
}
