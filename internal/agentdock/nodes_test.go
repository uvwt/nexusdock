package agentdock

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/nexusdock/internal/core"
)

func newTestStore(t *testing.T) (*Store, *sql.DB) {
	t.Helper()
	db, err := core.OpenSQLite(context.Background(), ":memory:", 1)
	if err != nil {
		t.Fatal(err)
	}
	if err := core.EnsureSchema(context.Background(), db); err != nil {
		db.Close()
		t.Fatal(err)
	}
	store, err := NewStore(db, "")
	if err != nil {
		db.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return store, db
}

func TestPairingCodeIsSingleUseAndStoresNoSecret(t *testing.T) {
	store, db := newTestStore(t)
	ctx := context.Background()
	pairing, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(ctx, PairInput{Code: pairing.Code, DeviceID: "device_12345678", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	if node.DeviceID != "device_12345678" || !node.Enabled {
		t.Fatalf("unexpected node: %#v", node)
	}
	if _, err := store.Pair(ctx, PairInput{Code: pairing.Code, DeviceID: "device_abcdefgh", Name: "Other"}); !errors.Is(err, ErrPairingCodeInvalid) {
		t.Fatalf("reused pairing code error = %v", err)
	}
	var legacyColumns int
	if err := db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('agentdock_devices') WHERE name IN ('endpoint', 'token')`).Scan(&legacyColumns); err != nil {
		t.Fatal(err)
	}
	if legacyColumns != 0 {
		t.Fatalf("agentdock_devices retains %d legacy secret/location columns", legacyColumns)
	}
}

func TestBridgeCapabilitiesPersistAcrossStoreRestart(t *testing.T) {
	ctx := t.Context()
	dbPath := filepath.Join(t.TempDir(), "nexus.db")
	db, err := core.OpenSQLite(ctx, dbPath, 1)
	if err != nil {
		t.Fatal(err)
	}
	if err := core.EnsureSchema(ctx, db); err != nil {
		t.Fatal(err)
	}
	store, err := NewStore(db, "")
	if err != nil {
		t.Fatal(err)
	}
	pairing, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(ctx, PairInput{Code: pairing.Code, DeviceID: "device_bridge_persist", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateHello(ctx, node.ID, Hello{
		DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion,
		BridgeCapabilities: []string{protocol.ArtifactReadCapability}, UIResources: []UIResourceCapability{},
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := core.OpenSQLite(ctx, dbPath, 1)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if err := core.EnsureSchema(ctx, reopened); err != nil {
		t.Fatal(err)
	}
	restartedStore, err := NewStore(reopened, "")
	if err != nil {
		t.Fatal(err)
	}
	got, err := restartedStore.BridgeCapabilities(ctx, node.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, []string{protocol.ArtifactReadCapability}) {
		t.Fatalf("bridge capabilities after restart = %#v", got)
	}
}

func TestHelloRequiresExplicitUIResources(t *testing.T) {
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_ui_required", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}

	_, err = store.UpdateHello(t.Context(), node.ID, Hello{
		DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion,
		UIResources: nil,
	})
	var validation ValidationError
	if !errors.As(err, &validation) || validation.Message != "AgentDock Bridge v2 握手必须声明 ui_resources" {
		t.Fatalf("missing ui_resources error = %#v", err)
	}

	if _, err := store.UpdateHello(t.Context(), node.ID, Hello{
		DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion,
		UIResources: []UIResourceCapability{},
	}); err != nil {
		t.Fatalf("explicit empty ui_resources should be valid: %v", err)
	}
}

func TestHelloPreservesUIResourcesWithoutCatalogFiltering(t *testing.T) {
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_ui_roundtrip", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	resources := []UIResourceCapability{
		{URI: protocol.ContextUIResourceURI, Contract: protocol.ContextUIContract, MIMEType: protocol.MCPAppMIMEType},
		{URI: "ui://agentdock/future-widget", Contract: "agentdock.future-widget.v7", MIMEType: "application/vnd.agentdock.widget+json"},
		{URI: protocol.WorkflowUIResourceURI, Contract: "agentdock.workflow.v99", MIMEType: "text/html;profile=future-mcp-app"},
	}
	if _, err := store.UpdateHello(t.Context(), node.ID, Hello{
		DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion, UIResources: resources,
	}); err != nil {
		t.Fatal(err)
	}
	got, err := store.UIResources(t.Context(), node.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, resources) {
		t.Fatalf("ui_resources = %#v, want exact %#v", got, resources)
	}
}

func TestHelloRejectsStructurallyInvalidUIResources(t *testing.T) {
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_ui_invalid", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	tests := []UIResourceCapability{
		{URI: "https://example.test/widget", Contract: "future.v1", MIMEType: "text/html"},
		{URI: "ui://agentdock/future", Contract: "", MIMEType: "text/html"},
		{URI: "ui://agentdock/future", Contract: "future.v1", MIMEType: "not a mime"},
	}
	for _, resource := range tests {
		if _, err := store.UpdateHello(t.Context(), node.ID, Hello{
			DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion, UIResources: []UIResourceCapability{resource},
		}); err == nil {
			t.Fatalf("structurally invalid ui resource was accepted: %#v", resource)
		}
	}
	duplicate := UIResourceCapability{URI: "ui://agentdock/future", Contract: "future.v1", MIMEType: "text/html"}
	if _, err := store.UpdateHello(t.Context(), node.ID, Hello{
		DeviceID: node.DeviceID, ProtocolVersion: ConnectionProtocolVersion, UIResources: []UIResourceCapability{duplicate, duplicate},
	}); err == nil {
		t.Fatal("duplicate ui resource URI was accepted")
	}
}

func TestHelloUpdatesCapabilitiesAndDisabledNodeIsRejected(t *testing.T) {
	store, _ := newTestStore(t)
	pairing, err := store.CreatePairingCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(t.Context(), PairInput{Code: pairing.Code, DeviceID: "device_12345678", Name: "DockMini"})
	if err != nil {
		t.Fatal(err)
	}
	updated, err := store.UpdateHello(t.Context(), node.ID, Hello{
		DeviceID: "device_12345678", Version: "0.8.0", ProtocolVersion: ConnectionProtocolVersion,
		OS: "linux", Arch: "amd64", Capabilities: []string{"read_file", "read_file", "exec_command"}, ToolContractHash: "sha256:test",
		BridgeCapabilities: []string{protocol.ArtifactReadCapability, protocol.ArtifactReadCapability},
		Tools:              []ToolDescriptor{{Name: "read_file", InputSchema: map[string]any{"type": "object"}}}, UIResources: []UIResourceCapability{},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(updated.Capabilities) != 2 || updated.LastSeenAt == nil {
		t.Fatalf("unexpected hello state: %#v", updated)
	}
	bridgeCapabilities, err := store.BridgeCapabilities(t.Context(), node.ID)
	if err != nil || !reflect.DeepEqual(bridgeCapabilities, []string{protocol.ArtifactReadCapability}) {
		t.Fatalf("bridge capabilities = %#v err=%v", bridgeCapabilities, err)
	}
	descriptors, err := store.ToolDescriptors(t.Context(), node.ID)
	if err != nil || len(descriptors) != 1 || descriptors[0].Name != "read_file" {
		t.Fatalf("tool descriptors = %#v err=%v", descriptors, err)
	}
	enabled := false
	if _, err := store.Update(t.Context(), node.ID, UpdateInput{Enabled: &enabled}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpdateHello(t.Context(), node.ID, Hello{DeviceID: node.DeviceID}); !errors.Is(err, ErrNodeDisabled) {
		t.Fatalf("disabled hello error = %v", err)
	}
}

func TestConcurrentPartialNodeUpdatesDoNotOverwriteOtherFields(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()
	pairing, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	node, err := store.Pair(ctx, PairInput{Code: pairing.Code, DeviceID: "device_concurrent_update", Name: "old"})
	if err != nil {
		t.Fatal(err)
	}

	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	store.now = func() time.Time {
		entered <- struct{}{}
		<-release
		return time.Unix(1, 0)
	}
	newName := "new"
	disabled := false
	errs := make(chan error, 2)
	go func() {
		_, err := store.Update(ctx, node.ID, UpdateInput{Name: &newName})
		errs <- err
	}()
	go func() {
		_, err := store.Update(ctx, node.ID, UpdateInput{Enabled: &disabled})
		errs <- err
	}()
	<-entered
	<-entered
	close(release)
	for range 2 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	got, err := store.Get(ctx, node.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "new" || got.Enabled {
		t.Fatalf("partial updates overwrote each other: name=%q enabled=%v", got.Name, got.Enabled)
	}
}

func TestPairingCodeFormatSpacesExpiryAndReplacement(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()
	now := time.Date(2026, 6, 1, 10, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return now }

	first, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := normalizePairingCode(first.Code); !ok || len(first.Code) != 6 {
		t.Fatalf("pairing code = %q, want 6 ASCII digits", first.Code)
	}
	if !first.ExpiresAt.Equal(now.Add(pairingCodeTTL)) {
		t.Fatalf("expires_at = %v, want %v", first.ExpiresAt, now.Add(pairingCodeTTL))
	}

	// 生成新配对码时作废旧的未消费配对码，缩小 6 位数字有效暴露窗口。
	second, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Pair(ctx, PairInput{Code: first.Code, DeviceID: "device_replaced_1", Name: "Old"}); !errors.Is(err, ErrPairingCodeInvalid) {
		t.Fatalf("superseded pairing code error = %v, want ErrPairingCodeInvalid", err)
	}

	// 非法格式配对码返回 ErrPairingCodeInvalid；空配对码返回参数校验错误。
	for _, malformed := range []string{"pair_legacy_long_code", "12345", "1234567", "12345a"} {
		if _, err := store.Pair(ctx, PairInput{Code: malformed, DeviceID: "device_bad_fmt", Name: "Bad"}); !errors.Is(err, ErrPairingCodeInvalid) {
			t.Fatalf("malformed code %q error = %v, want ErrPairingCodeInvalid", malformed, err)
		}
	}
	var validation ValidationError
	if _, err := store.Pair(ctx, PairInput{Code: "   ", DeviceID: "device_empty", Name: "Empty"}); !errors.As(err, &validation) {
		t.Fatalf("empty code error = %v, want ValidationError", err)
	}

	// 兼容用户输入带首尾空白与中间空格的 6 位配对码（如 "123 456"）。
	spaced := " " + second.Code[:3] + " " + second.Code[3:] + " "
	node, err := store.Pair(ctx, PairInput{Code: spaced, DeviceID: "device_spaced_code", Name: "Spaced"})
	if err != nil {
		t.Fatalf("spaced valid pairing code failed: %v", err)
	}
	if node.DeviceID != "device_spaced_code" {
		t.Fatalf("unexpected node: %#v", node)
	}

	// 超过 10 分钟 TTL 的配对码必须失效。
	third, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(pairingCodeTTL + time.Second)
	if _, err := store.Pair(ctx, PairInput{Code: third.Code, DeviceID: "device_expired", Name: "Expired"}); !errors.Is(err, ErrPairingCodeInvalid) {
		t.Fatalf("expired pairing code error = %v, want ErrPairingCodeInvalid", err)
	}
}

func TestPairingCodeUsesPersistedHMACKeyNotBareSHA256(t *testing.T) {
	ctx := t.Context()
	dataDir := t.TempDir()
	db, err := core.OpenSQLite(ctx, ":memory:", 1)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := core.EnsureSchema(ctx, db); err != nil {
		t.Fatal(err)
	}

	store, err := NewStore(db, dataDir)
	if err != nil {
		t.Fatal(err)
	}
	pairing, err := store.CreatePairingCode(ctx)
	if err != nil {
		t.Fatal(err)
	}

	var storedHash string
	if err := db.QueryRowContext(ctx, `SELECT code_hash FROM agentdock_pairing_codes`).Scan(&storedHash); err != nil {
		t.Fatal(err)
	}
	bareSHA := sha256.Sum256([]byte(pairing.Code))
	bareSHAHex := hex.EncodeToString(bareSHA[:])
	if storedHash == pairing.Code || strings.Contains(storedHash, pairing.Code) {
		t.Fatalf("database stored plaintext pairing code: %q", storedHash)
	}
	if storedHash == bareSHAHex {
		t.Fatalf("database stored bare SHA-256 instead of keyed HMAC: %q", storedHash)
	}
	if len(storedHash) != 64 {
		t.Fatalf("unexpected code_hash length = %d (%q)", len(storedHash), storedHash)
	}

	keyPath := filepath.Join(dataDir, "secrets", pairingCodeHMACKeyFile)
	keyInfo, err := os.Stat(keyPath)
	if err != nil {
		t.Fatalf("expected persisted HMAC key file at %s: %v", keyPath, err)
	}
	if runtime.GOOS != "windows" && keyInfo.Mode().Perm() != 0o600 {
		t.Fatalf("pairing HMAC key mode = %o, want 600", keyInfo.Mode().Perm())
	}

	// 进程重启后重新构造 Store 并从 dataDir/secrets 加载持久化 HMAC 密钥，仍可成功核验重启前生成的配对码。
	reopenedStore, err := NewStore(db, dataDir)
	if err != nil {
		t.Fatal(err)
	}
	node, err := reopenedStore.Pair(ctx, PairInput{Code: pairing.Code, DeviceID: "device_after_restart", Name: "Restarted"})
	if err != nil {
		t.Fatalf("pairing after restart with persisted HMAC key failed: %v", err)
	}
	if node.DeviceID != "device_after_restart" {
		t.Fatalf("unexpected node: %#v", node)
	}
}
