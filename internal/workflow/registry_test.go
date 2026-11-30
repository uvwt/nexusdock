package workflow

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestPublishUpsertsSingleFileAndUpdatesHash(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	first, err := registry.Publish(testTemplate("development.demo"))
	if err != nil {
		t.Fatal(err)
	}
	if first.PublishedAt == nil || first.UpdatedAt == nil {
		t.Fatalf("publish should set timestamps: %#v", first)
	}
	if first.Hash != templateHash(first) {
		t.Fatalf("first hash=%q want %q", first.Hash, templateHash(first))
	}
	if _, err := os.Stat(registry.PublishedFilePath("development.demo")); err != nil {
		t.Fatalf("single file <id>.json missing: %v", err)
	}

	updatedInput := testTemplate("development.demo")
	updatedInput.Title = "Updated demo workflow"
	updatedInput.Description = "Overwritten in place."
	updated, err := registry.Publish(updatedInput)
	if err != nil {
		t.Fatalf("upsert publish failed: %v", err)
	}
	if updated.Title != "Updated demo workflow" {
		t.Fatalf("updated title=%q", updated.Title)
	}
	if updated.Hash == first.Hash || updated.Hash != templateHash(updated) {
		t.Fatalf("updated hash=%q first=%q want=%q", updated.Hash, first.Hash, templateHash(updated))
	}
	if updated.PublishedAt == nil || !updated.PublishedAt.Equal(*first.PublishedAt) {
		t.Fatalf("upsert should preserve first published_at: got %v want %v", updated.PublishedAt, first.PublishedAt)
	}

	items, err := registry.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Title != "Updated demo workflow" {
		t.Fatalf("expected single overwritten template, got %#v", items)
	}
}

func TestPublishNormalizesCallerMetadata(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	template := testTemplate("development.demo")
	template.Hash = "sha256:caller-controlled"
	oldTime := time.Now().UTC().Add(-time.Hour)
	template.PublishedAt = &oldTime
	template.UpdatedAt = &oldTime

	published, err := registry.Publish(template)
	if err != nil {
		t.Fatal(err)
	}
	if published.PublishedAt == nil || published.PublishedAt.Equal(oldTime) {
		t.Fatalf("publish did not ignore caller published_at: %#v", published.PublishedAt)
	}
	if published.Hash != templateHash(published) || published.Hash == "sha256:caller-controlled" {
		t.Fatalf("publish hash=%q is not server generated", published.Hash)
	}
}

func TestDeleteRemovesTemplateFileAndPrunesVectorIndex(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	if _, err := registry.Publish(testTemplate("development.keep")); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.Publish(testTemplate("development.remove")); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	index := VectorIndex{
		Model:      "test-model",
		Generation: "sha256:old",
		Dimension:  2,
		UpdatedAt:  now,
		Documents: map[string]VectorDocument{
			"development.keep":   {ID: "development.keep", Hash: "h1", Text: "keep", Vector: []float64{1, 0}, UpdatedAt: now},
			"development.remove": {ID: "development.remove", Hash: "h2", Text: "remove", Vector: []float64{0, 1}, UpdatedAt: now},
		},
	}
	if err := writeTemplateJSON(registry.vectorIndexPath(), index); err != nil {
		t.Fatal(err)
	}

	deleted, err := registry.Delete("development.remove")
	if err != nil {
		t.Fatalf("delete failed: %v", err)
	}
	if deleted.ID != "development.remove" {
		t.Fatalf("deleted id=%q", deleted.ID)
	}
	if _, err := os.Stat(registry.PublishedFilePath("development.remove")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleted template file still exists: %v", err)
	}
	if _, err := registry.Get("development.remove"); err == nil {
		t.Fatal("expected deleted template not found")
	}

	// 向量索引中对应文档已被剔除，剩余模板仍保持一致。
	loaded, err := registry.loadVectorIndex("test-model", "")
	if err != nil {
		t.Fatalf("load pruned vector index: %v", err)
	}
	if len(loaded.Documents) != 1 {
		t.Fatalf("expected 1 remaining vector doc, got %#v", loaded.Documents)
	}
	if _, ok := loaded.Documents["development.keep"]; !ok {
		t.Fatalf("expected development.keep preserved in vector index")
	}
}

func TestMigrateLegacyVersionedFilesFlattensActiveAndCleansRetired(t *testing.T) {
	root := t.TempDir()
	publishedDir := filepath.Join(root, "published")
	if err := os.MkdirAll(publishedDir, 0o700); err != nil {
		t.Fatal(err)
	}

	// 1. 同一 ID 存在旧 retired + 多个 active 版本：应只保留最高版本的 active，写入 <id>.json。
	legacyV1 := `{"id":"development.demo","version":"1.0.0","title":"Demo v1","status":"retired","retired_at":"2026-01-01T00:00:00Z","completion_conditions":["ok"],"steps":[{"id":"s1","title":"Step 1","phase":"verify"}]}`
	legacyV2 := `{"id":"development.demo","version":"1.2.0","title":"Demo v1.2","status":"active","source_evolution_id":"evo_123","published_at":"2026-02-01T00:00:00Z","completion_conditions":["ok"],"steps":[{"id":"s1","title":"Step 1","phase":"verify"}]}`
	legacyV3 := `{"id":"development.demo","version":"1.10.0","title":"Demo v1.10","status":"active","published_at":"2026-03-01T00:00:00Z","completion_conditions":["ok"],"steps":[{"id":"s1","title":"Step 1","phase":"verify"}]}`
	// 2. 全部 retired 的 ID：不保留任何文件。
	retiredOnly := `{"id":"development.retired","version":"1.0.0","title":"Retired only","status":"retired","retired_at":"2026-01-02T00:00:00Z","completion_conditions":["ok"],"steps":[{"id":"s1","title":"Step 1","phase":"verify"}]}`
	// 3. 残留的 .publish-intent.json 也应自动清理。
	intent := `{"id":"development.demo","version":"1.10.0","published_at":"2026-03-01T00:00:00Z"}`

	files := map[string]string{
		"development.demo@1.0.0.json":    legacyV1,
		"development.demo@1.2.0.json":    legacyV2,
		"development.demo@1.10.0.json":   legacyV3,
		"development.retired@1.0.0.json": retiredOnly,
		".publish-intent.json":           intent,
	}
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(publishedDir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	registry := NewRegistry(root)
	items, err := registry.List()
	if err != nil {
		t.Fatalf("list after legacy migration failed: %v", err)
	}
	if len(items) != 1 {
		t.Fatalf("expected 1 active migrated template, got %#v", items)
	}
	if items[0].ID != "development.demo" || items[0].Title != "Demo v1.10" {
		t.Fatalf("unexpected migrated template: %#v", items[0])
	}
	if items[0].Hash != templateHash(items[0]) {
		t.Fatalf("migrated hash mismatch: got %q want %q", items[0].Hash, templateHash(items[0]))
	}

	entries, err := os.ReadDir(publishedDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "development.demo.json" {
		names := make([]string, 0, len(entries))
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("expected only development.demo.json remaining, got %v", names)
	}

	raw, err := os.ReadFile(filepath.Join(publishedDir, "development.demo.json"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, forbidden := range []string{`"version"`, `"status"`, `"retired_at"`, `"source_evolution_id"`} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("migrated file should not contain %s: %s", forbidden, text)
		}
	}
}

func TestRegistryRejectsCorruptTemplateFile(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	publishedPath := registry.PublishedFilePath("development.demo")
	if err := os.MkdirAll(filepath.Dir(publishedPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(publishedPath, []byte(`{"id":"development.demo","unknown":true}`), 0o600); err != nil {
		t.Fatalf("write corrupt published template: %v", err)
	}

	_, err := registry.Get("development.demo")
	if err == nil || !strings.Contains(err.Error(), "published") {
		t.Fatalf("corrupt published template was not reported: %v", err)
	}
}

func TestRegistryIgnoresLegacyFieldsOnDecode(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	publishedPath := registry.PublishedFilePath("development.legacy")
	if err := os.MkdirAll(filepath.Dir(publishedPath), 0o700); err != nil {
		t.Fatal(err)
	}
	legacyJSON := `{"id":"development.legacy","version":"1.0.0","title":"Legacy workflow","description":"From before flatten","source_evolution_id":"evo_0123456789abcdef","status":"active","retired_at":null,"match":{"keywords":["legacy"]},"completion_conditions":["ok"],"steps":[{"id":"step1","title":"Step 1","phase":"verify"}]}`
	if err := os.WriteFile(publishedPath, []byte(legacyJSON), 0o600); err != nil {
		t.Fatalf("write legacy published template: %v", err)
	}

	got, err := registry.Get("development.legacy")
	if err != nil {
		t.Fatalf("legacy published template should load cleanly: %v", err)
	}
	if got.ID != "development.legacy" || got.Title != "Legacy workflow" {
		t.Fatalf("unexpected decoded legacy template: %#v", got)
	}
}

func TestRegistryFilesRemainPrivate(t *testing.T) {
	registry := NewRegistry(t.TempDir())
	if err := registry.ensureDirs(); err != nil {
		t.Fatalf("ensure registry dirs: %v", err)
	}
	info, err := os.Stat(filepath.Join(registry.Root(), "published"))
	if err != nil {
		t.Fatalf("stat published: %v", err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o700 {
		t.Fatalf("published permissions=%#o want 0700", info.Mode().Perm())
	}
	if _, err := os.Stat(filepath.Join(registry.Root(), "drafts")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("drafts directory should not be created: %v", err)
	}
}

func testTemplate(id string) Template {
	return Template{
		ID:          id,
		Title:       "Demo workflow",
		Description: "Workflow registry behavior test.",
		Match: MatchRule{
			Keywords: []string{"demo"},
			Devices:  []string{"DockMini"},
			Type:     "development",
		},
		CompletionConditions: []string{"Registry state remains consistent."},
		Steps: []Step{
			{ID: "verify_registry", Title: "Verify registry state", Phase: "verify"},
		},
	}
}
