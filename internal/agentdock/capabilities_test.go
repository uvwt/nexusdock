package agentdock

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	protocol "github.com/uvwt/agentdock-protocol"
)

func TestSupportsBridgeCapabilityNegotiation(t *testing.T) {
	// 参与 bridge.capabilities.v1 协商的手机节点：未声明的桌面能力一律返回 false。
	phoneCaps := []string{
		protocol.CapabilitiesNegotiationCapability,
		protocol.ArtifactReadCapability,
	}
	if !SupportsBridgeCapability(phoneCaps, protocol.ArtifactReadCapability) {
		t.Fatal("phone node should support declared artifact.read")
	}
	for _, unsupported := range []string{
		protocol.ContextLocalCapability,
		protocol.RuntimeRequestCapability,
		protocol.ResourceReadCapability,
	} {
		if SupportsBridgeCapability(phoneCaps, unsupported) {
			t.Fatalf("negotiated phone node unexpectedly supports %q", unsupported)
		}
	}

	// 未携带 bridge.capabilities.v1 的旧版完整桌面节点：默认支持隐含能力，但 artifact.read 必须显式声明。
	legacyDesktopCaps := []string{}
	for _, implied := range []string{
		protocol.ContextLocalCapability,
		protocol.RuntimeRequestCapability,
		protocol.ResourceReadCapability,
	} {
		if !SupportsBridgeCapability(legacyDesktopCaps, implied) {
			t.Fatalf("legacy desktop node should implicitly support %q", implied)
		}
	}
	if SupportsBridgeCapability(legacyDesktopCaps, protocol.ArtifactReadCapability) {
		t.Fatal("legacy node without explicit artifact.read should not support artifact.read")
	}
	if !SupportsBridgeCapability([]string{protocol.ArtifactReadCapability}, protocol.ArtifactReadCapability) {
		t.Fatal("legacy node with explicit artifact.read should support artifact.read")
	}
}

func TestHubReadArtifactBytesVerifiesMultiChunkAndBoundaries(t *testing.T) {
	payload := bytes.Repeat([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x42}, 70000) // > 512 KiB, 2 chunks
	digest := sha256.Sum256(payload)
	sha := hex.EncodeToString(digest[:])
	expiresAt := time.Now().UTC().Add(time.Hour).Truncate(time.Second)

	t.Run("success multi-chunk", func(t *testing.T) {
		hub, nodeID, closeNode := startTestArtifactNode(t, []string{
			protocol.CapabilitiesNegotiationCapability,
			protocol.ArtifactReadCapability,
		}, payload, sha, "image/png", expiresAt, nil)
		defer closeNode()

		ref := ArtifactReference{
			ArtifactID: "art_img_1",
			Filename:   "screen.png",
			MIMEType:   "image/png",
			SizeBytes:  int64(len(payload)),
			SHA256:     sha,
			ExpiresAt:  expiresAt,
		}
		got, err := hub.ReadArtifactBytes(t.Context(), nodeID, ref, 2<<20)
		if err != nil {
			t.Fatalf("ReadArtifactBytes failed: %v", err)
		}
		if !bytes.Equal(got, payload) {
			t.Fatalf("ReadArtifactBytes payload len = %d, want %d", len(got), len(payload))
		}
	})

	t.Run("rejects size over limit before reading", func(t *testing.T) {
		reads := 0
		hub, nodeID, closeNode := startTestArtifactNode(t, []string{
			protocol.CapabilitiesNegotiationCapability,
			protocol.ArtifactReadCapability,
		}, payload, sha, "image/png", expiresAt, func(map[string]any, int64) {
			reads++
		})
		defer closeNode()

		ref := ArtifactReference{
			ArtifactID: "art_img_1",
			Filename:   "screen.png",
			MIMEType:   "image/png",
			SizeBytes:  int64(len(payload)),
			SHA256:     sha,
			ExpiresAt:  expiresAt,
		}
		if _, err := hub.ReadArtifactBytes(t.Context(), nodeID, ref, int64(len(payload))-1); err == nil {
			t.Fatal("expected error when size exceeds maxBytes")
		}
		if reads != 0 {
			t.Fatalf("artifact.read calls = %d, want 0", reads)
		}
	})

	t.Run("rejects sha256 mismatch", func(t *testing.T) {
		hub, nodeID, closeNode := startTestArtifactNode(t, []string{
			protocol.CapabilitiesNegotiationCapability,
			protocol.ArtifactReadCapability,
		}, payload, sha, "image/png", expiresAt, func(chunk map[string]any, offset int64) {
			if offset == 0 {
				corrupted := append([]byte(nil), payload[:protocol.MaxArtifactChunkBytes]...)
				corrupted[0] ^= 0xff
				chunk["data_base64"] = base64.StdEncoding.EncodeToString(corrupted)
			}
		})
		defer closeNode()

		ref := ArtifactReference{
			ArtifactID: "art_img_1",
			Filename:   "screen.png",
			MIMEType:   "image/png",
			SizeBytes:  int64(len(payload)),
			SHA256:     sha,
			ExpiresAt:  expiresAt,
		}
		if _, err := hub.ReadArtifactBytes(t.Context(), nodeID, ref, 2<<20); err == nil {
			t.Fatal("expected sha256 mismatch error")
		}
	})

	t.Run("rejects node without artifact.read capability", func(t *testing.T) {
		hub, nodeID, closeNode := startTestArtifactNode(t, []string{
			protocol.CapabilitiesNegotiationCapability,
		}, payload, sha, "image/png", expiresAt, nil)
		defer closeNode()

		ref := ArtifactReference{
			ArtifactID: "art_img_1",
			Filename:   "screen.png",
			MIMEType:   "image/png",
			SizeBytes:  int64(len(payload)),
			SHA256:     sha,
			ExpiresAt:  expiresAt,
		}
		if _, err := hub.ReadArtifactBytes(t.Context(), nodeID, ref, 2<<20); err != ErrNodeOffline {
			t.Fatalf("err = %v, want ErrNodeOffline", err)
		}
	})
}

func TestRuntimeBridgeRejectsPhoneNodeWithoutRuntimeRequestCapability(t *testing.T) {
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_android_phone", Name: "Pixel"})
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(store)
	connected := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := hub.Accept(w, r, node.ID, ""); err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		close(connected)
	}))
	defer srv.Close()

	socket, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer socket.Close()
	if err := socket.WriteJSON(connectionMessage{
		Type:            protocol.MessageNodeHello,
		ProtocolVersion: ConnectionProtocolVersion,
		Hello: &Hello{
			DeviceID:           node.DeviceID,
			Version:            "0.1.1",
			ProtocolVersion:    ConnectionProtocolVersion,
			OS:                 "android",
			Arch:               "arm64-v8a",
			Capabilities:       []string{"phone_screenshot"},
			BridgeCapabilities: []string{protocol.CapabilitiesNegotiationCapability, protocol.ArtifactReadCapability},
			UIResources:        []UIResourceCapability{},
		},
	}); err != nil {
		t.Fatal(err)
	}
	var ready connectionMessage
	if err := socket.ReadJSON(&ready); err != nil {
		t.Fatal(err)
	}
	<-connected

	if _, err := hub.RuntimeOverview(context.Background(), node.ID); err != ErrRuntimeRequestUnsupported {
		t.Fatalf("RuntimeOverview err = %v, want ErrRuntimeRequestUnsupported", err)
	}
	if _, err := hub.RuntimePlugins(context.Background(), node.ID); err != ErrRuntimeRequestUnsupported {
		t.Fatalf("RuntimePlugins err = %v, want ErrRuntimeRequestUnsupported", err)
	}

	// 手机节点离线后，已持久化的 Bridge 能力仍可明确判断不支持桌面 Runtime，不应退化为普通离线错误。
	hub.Disconnect(node.ID)
	listed, err := store.List(t.Context())
	if err != nil {
		t.Fatalf("store.List failed: %v", err)
	}
	if len(listed) != 1 || len(listed[0].BridgeCapabilities) != 2 {
		t.Fatalf("listed bridge_capabilities = %#v, want 2 items", listed)
	}
	if _, err := hub.RuntimeOverview(context.Background(), node.ID); err != ErrRuntimeRequestUnsupported {
		t.Fatalf("offline phone RuntimeOverview err = %v, want ErrRuntimeRequestUnsupported", err)
	}
}

func startTestArtifactNode(
	t *testing.T,
	bridgeCaps []string,
	payload []byte,
	sha, mimeType string,
	expiresAt time.Time,
	mutate func(chunk map[string]any, offset int64),
) (*Hub, string, func()) {
	t.Helper()
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_art_bytes", Name: "AndroidPhone"})
	if err != nil {
		t.Fatal(err)
	}
	hub := NewHub(store)
	connected := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := hub.Accept(w, r, node.ID, ""); err != nil {
			t.Errorf("accept: %v", err)
			return
		}
		close(connected)
	}))
	socket, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		srv.Close()
		t.Fatal(err)
	}
	if err := socket.WriteJSON(connectionMessage{
		Type:            protocol.MessageNodeHello,
		ProtocolVersion: ConnectionProtocolVersion,
		Hello: &Hello{
			DeviceID:           node.DeviceID,
			Version:            "0.1.1",
			ProtocolVersion:    ConnectionProtocolVersion,
			OS:                 "android",
			Arch:               "arm64-v8a",
			Capabilities:       []string{"phone_screenshot"},
			BridgeCapabilities: bridgeCaps,
			UIResources:        []UIResourceCapability{},
		},
	}); err != nil {
		_ = socket.Close()
		srv.Close()
		t.Fatal(err)
	}
	var ready connectionMessage
	if err := socket.ReadJSON(&ready); err != nil {
		_ = socket.Close()
		srv.Close()
		t.Fatal(err)
	}
	<-connected

	go func() {
		for {
			var invoke map[string]any
			if err := socket.ReadJSON(&invoke); err != nil {
				return
			}
			args, _ := invoke["arguments"].(map[string]any)
			offset := int64(args["offset"].(float64))
			maxBytes := int64(args["max_bytes"].(float64))
			end := offset + maxBytes
			if end > int64(len(payload)) {
				end = int64(len(payload))
			}
			chunk := map[string]any{
				"artifact_id": "art_img_1",
				"filename":    "screen.png",
				"mime_type":   mimeType,
				"size_bytes":  len(payload),
				"sha256":      sha,
				"created_at":  time.Now().UTC(),
				"expires_at":  expiresAt,
				"offset":      offset,
				"next_offset": end,
				"data_base64": base64.StdEncoding.EncodeToString(payload[offset:end]),
				"eof":         end == int64(len(payload)),
			}
			if mutate != nil {
				mutate(chunk, offset)
			}
			encoded, _ := json.Marshal(chunk)
			if err := socket.WriteJSON(map[string]any{
				"type":       protocol.MessageToolResult,
				"request_id": invoke["request_id"],
				"result":     json.RawMessage(encoded),
			}); err != nil {
				return
			}
		}
	}()

	return hub, node.ID, func() {
		_ = socket.Close()
		srv.Close()
	}
}
