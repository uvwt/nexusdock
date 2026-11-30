package workflow

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestEmbedTextsPreservesWorkflowEndpointRule(t *testing.T) {
	var path string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"index": 0, "embedding": []float64{1, 0}}}})
	}))
	defer server.Close()

	vectors, err := embedTexts(t.Context(), AIConfig{
		Endpoint: server.URL + "/custom",
		Model:    "test-model",
		Timeout:  time.Second,
	}, []string{"workflow"})
	if err != nil {
		t.Fatal(err)
	}
	if path != "/custom/v1/embeddings" {
		t.Fatalf("workflow embedding path=%q", path)
	}
	if len(vectors) != 1 {
		t.Fatalf("unexpected vectors: %#v", vectors)
	}
}

func TestEmbedTextsPreservesWorkflowStatusErrorText(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "upstream detail should stay hidden", http.StatusTooManyRequests)
	}))
	defer server.Close()

	_, err := embedTexts(t.Context(), AIConfig{
		Endpoint: server.URL,
		Model:    "test-model",
		Timeout:  time.Second,
	}, []string{"workflow"})
	if err == nil || err.Error() != "embedding endpoint returned 429 Too Many Requests" {
		t.Fatalf("workflow embedding error=%v", err)
	}
}

func TestReindexRejectsDimensionMismatch(t *testing.T) {
	embedding := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{
			{"index": 0, "embedding": []float64{1, 0}},
			{"index": 1, "embedding": []float64{0, 1, 0}},
		}})
	}))
	defer embedding.Close()

	registry := NewRegistry(t.TempDir())
	ai := AIConfig{Enabled: true, Endpoint: embedding.URL, Model: "test-model", Timeout: time.Second}
	for _, id := range []string{"development.first", "development.second"} {
		if _, err := registry.Publish(testTemplate(id)); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := registry.ReindexVectors(context.Background(), ai); err == nil || !strings.Contains(err.Error(), "dimension mismatch") {
		t.Fatalf("dimension mismatch was not rejected: %v", err)
	}
	if _, err := os.Stat(registry.vectorIndexPath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("invalid workflow vector index was written: %v", err)
	}
}

func TestVectorIndexInfoDistinguishesStaleAndInvalid(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	ai := AIConfig{Enabled: true, Endpoint: "http://example.invalid", Model: "new-model"}
	stale := VectorIndex{Model: "old-model", Dimension: 1, UpdatedAt: time.Now().UTC(), Documents: map[string]VectorDocument{
		"development.demo": {
			ID: "development.demo", Hash: "sha256:test", Text: "demo", Vector: []float64{1}, UpdatedAt: time.Now().UTC(),
		},
	}}
	if err := writeTemplateJSON(registry.vectorIndexPath(), stale); err != nil {
		t.Fatal(err)
	}
	if status, count := registry.VectorIndexInfo(ai); status != VectorIndexStale || count != 0 {
		t.Fatalf("stale index info status=%q count=%d", status, count)
	}

	if err := os.WriteFile(registry.vectorIndexPath(), []byte(`{bad json`), 0o600); err != nil {
		t.Fatal(err)
	}
	if status, count := registry.VectorIndexInfo(ai); status != VectorIndexInvalid || count != 0 {
		t.Fatalf("invalid index info status=%q count=%d", status, count)
	}
}

func TestVectorIndexValidationRejectsInconsistentDocument(t *testing.T) {
	index := VectorIndex{Model: "test-model", Dimension: 2, Documents: map[string]VectorDocument{
		"development.demo": {ID: "development.demo", Vector: []float64{1}},
	}}
	if err := validateVectorIndex(index, "test-model"); err == nil {
		t.Fatal("inconsistent workflow vector index was accepted")
	}
}

func TestVectorIndexBecomesStaleWhenTemplatesChange(t *testing.T) {
	embedding := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"embeddings": [][]float64{{1, 0}}})
	}))
	defer embedding.Close()

	registry := NewRegistry(t.TempDir())
	ai := AIConfig{Enabled: true, Endpoint: embedding.URL, Model: "test-model", Timeout: time.Second}
	if _, err := registry.Publish(testTemplate("development.demo")); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.ReindexVectors(t.Context(), ai); err != nil {
		t.Fatalf("initial reindex: %v", err)
	}
	if status, count := registry.VectorIndexInfo(ai); status != VectorIndexReady || count != 1 {
		t.Fatalf("initial index status=%q count=%d", status, count)
	}

	updated := testTemplate("development.demo")
	updated.Title = "Updated demo workflow"
	if _, err := registry.Publish(updated); err != nil {
		t.Fatal(err)
	}
	if status, count := registry.VectorIndexInfo(ai); status != VectorIndexStale || count != 0 {
		t.Fatalf("changed registry should stale index: status=%q count=%d", status, count)
	}
	snapshot, err := registry.VectorIndexSnapshot(ai)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.Status != VectorIndexStale {
		t.Fatalf("snapshot status=%q, want stale", snapshot.Status)
	}
}

func TestReindexDoesNotPublishSnapshotFromOldRegistryGeneration(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	embedding := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		once.Do(func() { close(started) })
		<-release
		_ = json.NewEncoder(w).Encode(map[string]any{"embeddings": [][]float64{{1, 0}}})
	}))
	defer embedding.Close()

	registry := NewRegistry(t.TempDir())
	ai := AIConfig{Enabled: true, Endpoint: embedding.URL, Model: "test-model", Timeout: time.Second}
	if _, err := registry.Publish(testTemplate("development.demo")); err != nil {
		t.Fatal(err)
	}
	errCh := make(chan error, 1)
	go func() {
		_, err := registry.ReindexVectors(context.Background(), ai)
		errCh <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("embedding request did not start")
	}
	updated := testTemplate("development.demo")
	updated.Title = "Updated during reindex"
	if _, err := registry.Publish(updated); err != nil {
		t.Fatal(err)
	}
	close(release)
	if err := <-errCh; !errors.Is(err, errRegistryChangedDuringReindex) {
		t.Fatalf("reindex error=%v, want registry changed", err)
	}
	if _, err := os.Stat(registry.vectorIndexPath()); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale generation index should not be written: %v", err)
	}
}

func TestLegacyVectorIndexWithoutGenerationIsStale(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	ai := AIConfig{Enabled: true, Endpoint: "http://example.invalid", Model: "test-model"}
	legacyJSON := `{"model":"test-model","dimension":1,"updated_at":"2026-01-01T00:00:00Z","documents":{"development.demo@1.0.0":{"id":"development.demo","version":"1.0.0","hash":"sha256:test","text":"demo","vector":[1]}}}`
	if err := os.WriteFile(registry.vectorIndexPath(), []byte(legacyJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	if status, count := registry.VectorIndexInfo(ai); status != VectorIndexStale || count != 0 {
		t.Fatalf("legacy index status=%q count=%d", status, count)
	}
}
