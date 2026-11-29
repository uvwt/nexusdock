package httpx

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/nexusdock/internal/agentdock"
	"github.com/uvwt/nexusdock/internal/config"
	"github.com/uvwt/nexusdock/internal/workflow"
)

type phoneNodeFixture struct {
	server        *Server
	node          agentdock.Node
	artifactReads *atomic.Int32
	contextReads  *atomic.Int32
	closeFn       func()
}

func startPhoneArtifactFixture(
	t *testing.T,
	bridgeCaps []string,
	toolDescriptor agentdock.ToolDescriptor,
	toolResult map[string]any,
	artifactPayload []byte,
	chunkMutator func(chunk map[string]any, offset int64),
) phoneNodeFixture {
	t.Helper()
	store := newHTTPTestAgentDockStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), agentdock.PairInput{
		Code:     pairing.Code,
		DeviceID: "device_android_pixel",
		Name:     "Xiaomi 22041216C",
	})
	if err != nil {
		t.Fatal(err)
	}
	hub := agentdock.NewHub(store)
	server := &Server{
		cfg:                 config.Config{PublicURL: "https://nexus.example.test"},
		agentDock:           store,
		agentDockHub:        hub,
		publishedToolBridge: agentdock.NewPublishedToolBridge(store, slog.Default()),
		artifacts:           agentdock.NewArtifactService(t.TempDir()),
		workflowRegistry:    workflow.NewRegistry(t.TempDir()),
		logger:              slog.Default(),
	}
	server.initializeMCPGateway()

	connected := make(chan struct{})
	bridge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := hub.Accept(w, r, node.ID, server.cfg.PublicURL); err != nil {
			t.Errorf("accept phone node: %v", err)
			return
		}
		close(connected)
	}))

	socket, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(bridge.URL, "http"), nil)
	if err != nil {
		bridge.Close()
		t.Fatal(err)
	}
	if err := socket.WriteJSON(map[string]any{
		"type":             protocol.MessageNodeHello,
		"protocol_version": agentdock.ConnectionProtocolVersion,
		"hello": map[string]any{
			"device_id":           node.DeviceID,
			"version":             "0.1.1",
			"protocol_version":    agentdock.ConnectionProtocolVersion,
			"os":                  "android",
			"arch":                "arm64-v8a",
			"capabilities":        []string{toolDescriptor.Name},
			"bridge_capabilities": bridgeCaps,
			"tools":               []agentdock.ToolDescriptor{toolDescriptor},
			"ui_resources":        []any{},
		},
	}); err != nil {
		_ = socket.Close()
		bridge.Close()
		t.Fatal(err)
	}
	var ready map[string]any
	if err := socket.ReadJSON(&ready); err != nil {
		_ = socket.Close()
		bridge.Close()
		t.Fatal(err)
	}
	<-connected

	var artifactReads atomic.Int32
	var contextReads atomic.Int32
	go func() {
		for {
			var invoke map[string]any
			if err := socket.ReadJSON(&invoke); err != nil {
				return
			}
			op, _ := invoke["operation"].(string)
			switch op {
			case protocol.OperationToolCall:
				encoded, _ := json.Marshal(toolResult)
				_ = socket.WriteJSON(map[string]any{
					"type":       protocol.MessageToolResult,
					"request_id": invoke["request_id"],
					"result":     json.RawMessage(encoded),
				})
			case protocol.OperationArtifactRead:
				artifactReads.Add(1)
				args, _ := invoke["arguments"].(map[string]any)
				offset := int64(args["offset"].(float64))
				maxBytes := int64(args["max_bytes"].(float64))
				end := offset + maxBytes
				if end > int64(len(artifactPayload)) {
					end = int64(len(artifactPayload))
				}
				structured, _ := toolResult["structuredContent"].(map[string]any)
				chunk := map[string]any{
					"artifact_id": structured["artifact_id"],
					"filename":    structured["filename"],
					"mime_type":   structured["mime_type"],
					"size_bytes":  len(artifactPayload),
					"sha256":      structured["sha256"],
					"created_at":  time.Now().UTC(),
					"expires_at":  structured["expires_at"],
					"offset":      offset,
					"next_offset": end,
					"data_base64": base64.StdEncoding.EncodeToString(artifactPayload[offset:end]),
					"eof":         end == int64(len(artifactPayload)),
				}
				if chunkMutator != nil {
					chunkMutator(chunk, offset)
				}
				encoded, _ := json.Marshal(chunk)
				_ = socket.WriteJSON(map[string]any{
					"type":       protocol.MessageToolResult,
					"request_id": invoke["request_id"],
					"result":     json.RawMessage(encoded),
				})
			case protocol.OperationContextLocal:
				contextReads.Add(1)
				_ = socket.WriteJSON(map[string]any{
					"type":       protocol.MessageToolError,
					"request_id": invoke["request_id"],
					"error": map[string]any{
						"code":    "UNSUPPORTED",
						"message": "phone node does not support context.local",
					},
				})
			}
		}
	}()

	return phoneNodeFixture{
		server:        server,
		node:          node,
		artifactReads: &artifactReads,
		contextReads:  &contextReads,
		closeFn: func() {
			_ = socket.Close()
			bridge.Close()
		},
	}
}

func connectInMemoryMCPClient(t *testing.T, server *Server) (*mcpsdk.ClientSession, func()) {
	t.Helper()
	clientTransport, serverTransport := mcpsdk.NewInMemoryTransports()
	serverSession, err := server.mcp.server.Connect(t.Context(), serverTransport, nil)
	if err != nil {
		t.Fatal(err)
	}
	client := mcpsdk.NewClient(&mcpsdk.Implementation{Name: "phone-artifact-test", Version: "1"}, nil)
	clientSession, err := client.Connect(t.Context(), clientTransport, nil)
	if err != nil {
		_ = serverSession.Close()
		t.Fatal(err)
	}
	return clientSession, func() {
		_ = clientSession.Close()
		_ = serverSession.Close()
	}
}

func TestPhoneScreenshotAutoInlinesImageContentAndStripsInternalMeta(t *testing.T) {
	imageBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
	digest := sha256.Sum256(imageBytes)
	sha := hex.EncodeToString(digest[:])
	expiresAt := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)

	descriptor := agentdock.ToolDescriptor{
		Name:        "phone_screenshot",
		Description: "Capture the current Android screen",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		Meta: map[string]any{
			artifactPresentationMetaKey: artifactPresentationImage,
		},
	}
	structured := map[string]any{
		"artifact_id": "art_phone_shot_1",
		"filename":    "screenshot.png",
		"mime_type":   "image/png",
		"size_bytes":  len(imageBytes),
		"sha256":      sha,
		"expires_at":  expiresAt.Format(time.RFC3339Nano),
	}
	toolResult := map[string]any{
		"isError":           false,
		"structuredContent": structured,
		"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
	}

	fixture := startPhoneArtifactFixture(
		t,
		[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
		descriptor,
		toolResult,
		imageBytes,
		nil,
	)
	defer fixture.closeFn()

	clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
	defer closeClient()

	// 1. tools/list 必须暴露 phone_screenshot，且剥离内部 nexusdock/artifactPresentation。
	listed, err := clientSession.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var phoneTool *mcpsdk.Tool
	for _, tool := range listed.Tools {
		if tool.Name == "phone_screenshot" {
			phoneTool = tool
			break
		}
	}
	if phoneTool == nil {
		t.Fatal("phone_screenshot not published in tools/list")
	}
	if phoneTool.Meta != nil {
		if _, leaked := phoneTool.Meta[artifactPresentationMetaKey]; leaked {
			t.Fatalf("tools/list leaked internal meta key %q: %#v", artifactPresentationMetaKey, phoneTool.Meta)
		}
	}

	// 2. 单次 tools/call 自动内联 ImageContent，同时保留带签名 url 的文本与 structuredContent。
	callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
		Name:      "phone_screenshot",
		Arguments: map[string]any{"node_id": fixture.node.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if callRes.IsError {
		t.Fatalf("phone_screenshot unexpectedly returned isError=true: %#v", callRes)
	}
	if fixture.artifactReads.Load() != 1 {
		t.Fatalf("artifact.read count = %d, want 1", fixture.artifactReads.Load())
	}
	var imageBlock *mcpsdk.ImageContent
	for _, content := range callRes.Content {
		if img, ok := content.(*mcpsdk.ImageContent); ok {
			imageBlock = img
		}
	}
	if imageBlock == nil {
		t.Fatalf("missing ImageContent in tool result: %#v", callRes.Content)
	}
	if imageBlock.MIMEType != "image/png" || !bytes.Equal(imageBlock.Data, imageBytes) {
		t.Fatalf("unexpected image block mime=%q len=%d", imageBlock.MIMEType, len(imageBlock.Data))
	}
	structuredOut, _ := callRes.StructuredContent.(map[string]any)
	if gotURL, _ := structuredOut["url"].(string); !strings.HasPrefix(gotURL, "https://nexus.example.test/artifacts/public/") {
		t.Fatalf("expected signed download url, got %q", gotURL)
	}

	// 3. agentdock_context 应对仅声明 bridge.capabilities.v1 + artifact.read 的手机节点正常返回且不发 context.local。
	fleetCtx, err := fixture.server.callFleetAgentDockContext(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if fixture.contextReads.Load() != 0 {
		t.Fatalf("context.local should not be invoked for phone node, got %d", fixture.contextReads.Load())
	}
	nodesOut, _ := fleetCtx["nodes"].([]any)
	if len(nodesOut) != 1 {
		t.Fatalf("fleet context nodes = %#v", nodesOut)
	}
	phoneEntry, _ := nodesOut[0].(map[string]any)
	if phoneEntry["online"] != true || phoneEntry["os"] != "android" || phoneEntry["arch"] != "arm64-v8a" {
		t.Fatalf("unexpected phone node fleet context entry: %#v", phoneEntry)
	}
	if errText, _ := phoneEntry["error"].(string); errText != "" {
		t.Fatalf("phone node fleet context should not report error, got %q", errText)
	}

	// 4. 控制台 Runtime API 访问窄能力手机节点返回 501，而非 503/500 假异常。
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/v1/runtime/nodes/"+fixture.node.ID+"/overview", nil)
	req.SetPathValue("nodeID", fixture.node.ID)
	fixture.server.runtimeOverview(rec, req)
	if rec.Code != http.StatusNotImplemented {
		t.Fatalf("runtimeOverview status for phone node = %d, want 501 body=%s", rec.Code, rec.Body.String())
	}
}

func TestArtifactPresentationImageSecurityBoundaries(t *testing.T) {
	expiresAt := time.Now().UTC().Add(10 * time.Minute).Truncate(time.Second)

	t.Run("oversize rejected before reading", func(t *testing.T) {
		descriptor := agentdock.ToolDescriptor{
			Name:        "phone_screenshot",
			InputSchema: map[string]any{"type": "object"},
			Meta:        map[string]any{artifactPresentationMetaKey: artifactPresentationImage},
		}
		structured := map[string]any{
			"artifact_id": "art_big",
			"filename":    "huge.png",
			"mime_type":   "image/png",
			"size_bytes":  maxInlineImageArtifactBytes + 1,
			"sha256":      strings.Repeat("a", 64),
			"expires_at":  expiresAt.Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			descriptor,
			toolResult,
			[]byte("unused"),
			nil,
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "phone_screenshot",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		assertImageArtifactErrorResult(t, callRes, "IMAGE_ARTIFACT_INVALID", false)
		if fixture.artifactReads.Load() != 0 {
			t.Fatalf("oversize image should be rejected before artifact.read, got %d reads", fixture.artifactReads.Load())
		}
	})

	t.Run("unsupported MIME rejected before reading", func(t *testing.T) {
		descriptor := agentdock.ToolDescriptor{
			Name:        "phone_screenshot",
			InputSchema: map[string]any{"type": "object"},
			Meta:        map[string]any{artifactPresentationMetaKey: artifactPresentationImage},
		}
		structured := map[string]any{
			"artifact_id": "art_svg",
			"filename":    "evil.svg",
			"mime_type":   "image/svg+xml",
			"size_bytes":  16,
			"sha256":      strings.Repeat("b", 64),
			"expires_at":  expiresAt.Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			descriptor,
			toolResult,
			[]byte("<svg></svg>"),
			nil,
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "phone_screenshot",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		assertImageArtifactErrorResult(t, callRes, "IMAGE_ARTIFACT_INVALID", false)
		if fixture.artifactReads.Load() != 0 {
			t.Fatalf("unsupported MIME should be rejected before artifact.read, got %d reads", fixture.artifactReads.Load())
		}
	})

	t.Run("sha256 mismatch returns IMAGE_ARTIFACT_READ_FAILED without image block", func(t *testing.T) {
		imageBytes := []byte("real-webp-bytes")
		digest := sha256.Sum256(imageBytes)
		sha := hex.EncodeToString(digest[:])
		descriptor := agentdock.ToolDescriptor{
			Name:        "phone_screenshot",
			InputSchema: map[string]any{"type": "object"},
			Meta:        map[string]any{artifactPresentationMetaKey: artifactPresentationImage},
		}
		structured := map[string]any{
			"artifact_id": "art_corrupt",
			"filename":    "shot.webp",
			"mime_type":   "image/webp",
			"size_bytes":  len(imageBytes),
			"sha256":      sha,
			"expires_at":  expiresAt.Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			descriptor,
			toolResult,
			imageBytes,
			func(chunk map[string]any, _ int64) {
				tampered := append([]byte(nil), imageBytes...)
				tampered[0] ^= 0xff
				chunk["data_base64"] = base64.StdEncoding.EncodeToString(tampered)
			},
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "phone_screenshot",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		assertImageArtifactErrorResult(t, callRes, "IMAGE_ARTIFACT_READ_FAILED", true)
	})

	t.Run("node without artifact.read capability returns IMAGE_ARTIFACT_UNAVAILABLE", func(t *testing.T) {
		imageBytes := []byte("jpeg-bytes")
		digest := sha256.Sum256(imageBytes)
		sha := hex.EncodeToString(digest[:])
		descriptor := agentdock.ToolDescriptor{
			Name:        "phone_screenshot",
			InputSchema: map[string]any{"type": "object"},
			Meta:        map[string]any{artifactPresentationMetaKey: artifactPresentationImage},
		}
		structured := map[string]any{
			"artifact_id": "art_no_cap",
			"filename":    "shot.jpg",
			"mime_type":   "image/jpeg",
			"size_bytes":  len(imageBytes),
			"sha256":      sha,
			"expires_at":  expiresAt.Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability},
			descriptor,
			toolResult,
			imageBytes,
			nil,
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "phone_screenshot",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		assertImageArtifactErrorResult(t, callRes, "IMAGE_ARTIFACT_UNAVAILABLE", false)
		if fixture.artifactReads.Load() != 0 {
			t.Fatalf("node without artifact.read should have 0 reads, got %d", fixture.artifactReads.Load())
		}
	})

	t.Run("non-presentation image artifact keeps original behavior without reading bytes", func(t *testing.T) {
		imageBytes := []byte("published-png-bytes")
		digest := sha256.Sum256(imageBytes)
		sha := hex.EncodeToString(digest[:])
		descriptor := agentdock.ToolDescriptor{
			Name:        "file_publish",
			InputSchema: map[string]any{"type": "object"},
		}
		structured := map[string]any{
			"artifact_id": "art_pub_1",
			"filename":    "photo.png",
			"mime_type":   "image/png",
			"size_bytes":  len(imageBytes),
			"sha256":      sha,
			"expires_at":  expiresAt.Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			descriptor,
			toolResult,
			imageBytes,
			nil,
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "file_publish",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		if callRes.IsError {
			t.Fatalf("file_publish unexpectedly failed: %#v", callRes)
		}
		if fixture.artifactReads.Load() != 0 {
			t.Fatalf("file_publish without presentation meta should not call artifact.read, got %d", fixture.artifactReads.Load())
		}
		for _, content := range callRes.Content {
			if _, isImage := content.(*mcpsdk.ImageContent); isImage {
				t.Fatal("file_publish without presentation meta must not inline ImageContent")
			}
		}
		structuredOut, _ := callRes.StructuredContent.(map[string]any)
		if gotURL, _ := structuredOut["url"].(string); !strings.HasPrefix(gotURL, "https://nexus.example.test/artifacts/public/") {
			t.Fatalf("file_publish should still receive signed download url, got %q", gotURL)
		}
	})

	t.Run("expired image artifact rejected before reading", func(t *testing.T) {
		descriptor := agentdock.ToolDescriptor{
			Name:        "phone_screenshot",
			InputSchema: map[string]any{"type": "object"},
			Meta:        map[string]any{artifactPresentationMetaKey: artifactPresentationImage},
		}
		structured := map[string]any{
			"artifact_id": "art_expired",
			"filename":    "old.png",
			"mime_type":   "image/png",
			"size_bytes":  32,
			"sha256":      strings.Repeat("c", 64),
			"expires_at":  time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano),
		}
		toolResult := map[string]any{
			"isError":           false,
			"structuredContent": structured,
			"content":           []any{map[string]any{"type": "text", "text": prettyJSON(structured)}},
		}
		fixture := startPhoneArtifactFixture(
			t,
			[]string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			descriptor,
			toolResult,
			[]byte("expired"),
			nil,
		)
		defer fixture.closeFn()

		clientSession, closeClient := connectInMemoryMCPClient(t, fixture.server)
		defer closeClient()

		callRes, err := clientSession.CallTool(t.Context(), &mcpsdk.CallToolParams{
			Name:      "phone_screenshot",
			Arguments: map[string]any{"node_id": fixture.node.ID},
		})
		if err != nil {
			t.Fatal(err)
		}
		assertImageArtifactErrorResult(t, callRes, "IMAGE_ARTIFACT_INVALID", false)
		if fixture.artifactReads.Load() != 0 {
			t.Fatalf("expired image should be rejected before artifact.read, got %d reads", fixture.artifactReads.Load())
		}
	})
}

func assertImageArtifactErrorResult(t *testing.T, res *mcpsdk.CallToolResult, wantCode string, wantRetryable bool) {
	t.Helper()
	if res == nil || !res.IsError {
		t.Fatalf("expected isError=true result, got %#v", res)
	}
	for _, content := range res.Content {
		if _, isImage := content.(*mcpsdk.ImageContent); isImage {
			t.Fatal("failed image artifact result must not contain ImageContent")
		}
	}
	structured, ok := res.StructuredContent.(map[string]any)
	if !ok {
		t.Fatalf("expected structuredContent map, got %#v", res.StructuredContent)
	}
	if structured["code"] != wantCode {
		t.Fatalf("error code = %v, want %q", structured["code"], wantCode)
	}
	if structured["retryable"] != wantRetryable {
		t.Fatalf("retryable = %v, want %v", structured["retryable"], wantRetryable)
	}
	if structured["artifact_id"] == "" {
		t.Fatalf("expected artifact metadata preserved in error details: %#v", structured)
	}
}
