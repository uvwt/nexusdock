package httpx

import (
	"reflect"
	"strings"
	"testing"

	"github.com/uvwt/nexusdock/internal/workflow"
)

func TestCentralWorkflowTemplateManageGetManyReturnsFullTemplatesForModelComposition(t *testing.T) {
	dataDir := t.TempDir()
	server := &Server{workflowRegistry: newTestWorkflowRegistry(dataDir)}
	for _, id := range []string{"development.a", "development.b"} {
		if _, err := server.workflowRegistry.Publish(testWorkflowTemplate(id)); err != nil {
			t.Fatal(err)
		}
	}

	result, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":       "get_many",
		"template_ids": []string{"development.a", "development.b", "development.a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", result)
	if result["action"] != "get_many" || result["count"] != 2 || result["composition_required"] != true {
		t.Fatalf("unexpected get_many response: %#v", result)
	}
	nextAction, _ := result["next_required_action"].(string)
	if !strings.Contains(nextAction, "task_create") || !strings.Contains(nextAction, "task_manage action=create") {
		t.Fatalf("get_many next_required_action=%q should prefer task_create with legacy fallback", nextAction)
	}
	templates, ok := result["templates"].([]workflow.Template)
	if !ok || len(templates) != 2 {
		t.Fatalf("templates=%#v", result["templates"])
	}
	if templates[0].ID != "development.a" || templates[1].ID != "development.b" {
		t.Fatalf("unexpected template order: %#v", templates)
	}
}

func TestCentralWorkflowTemplateManageGetManyRejectsTooFewOrTooManyIDs(t *testing.T) {
	server := &Server{workflowRegistry: newTestWorkflowRegistry(t.TempDir())}
	for _, ids := range [][]string{
		{"development.only"},
		{"development.a", "development.b", "development.c", "development.d"},
	} {
		if _, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
			"action":       "get_many",
			"template_ids": ids,
		}); err == nil {
			t.Fatalf("expected error for template_ids=%v", ids)
		}
	}
}

func TestCentralWorkflowTemplateManagePublishUpsertGetAndDelete(t *testing.T) {
	server := &Server{workflowRegistry: newTestWorkflowRegistry(t.TempDir())}
	template, err := asBoundaryMap(testWorkflowTemplate("development.contract"))
	if err != nil {
		t.Fatal(err)
	}

	published, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":   "publish",
		"template": template,
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", published)

	// 同 ID 再次 publish 覆盖更新（不传 version，也可容忍传入旧 version）。
	template["title"] = "Updated contract workflow"
	template["version"] = "2.0.0"
	republished, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":   "publish",
		"template": template,
	})
	if err != nil {
		t.Fatalf("upsert publish failed: %v", err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", republished)

	got, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":      "get",
		"template_id": "development.contract",
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", got)
	gotTpl, ok := got["template"].(workflow.Template)
	if !ok || gotTpl.Title != "Updated contract workflow" {
		t.Fatalf("expected updated template from get, got %#v", got["template"])
	}

	listed, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action": "list",
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", listed)
	if listed["count"] != 1 {
		t.Fatalf("expected 1 listed template, got %#v", listed)
	}

	matched, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action": "match",
		"goal":   "demo contract workflow",
		"device": "DockMini",
		"type":   "development",
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", matched)

	vectorIndex, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action": "vector_index",
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", vectorIndex)

	deleted, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":      "delete",
		"template_id": "development.contract",
	})
	if err != nil {
		t.Fatal(err)
	}
	assertCentralToolResultMatchesOutputSchema(t, "workflow_template_manage", deleted)
	if deleted["deleted"] != true || deleted["template_id"] != "development.contract" {
		t.Fatalf("unexpected delete response: %#v", deleted)
	}

	if _, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":      "get",
		"template_id": "development.contract",
	}); err == nil {
		t.Fatal("expected deleted template get to fail")
	}

	// 旧 retire 动作已移除。
	if _, err := callNexusToolForTest(t, server, t.Context(), "workflow_template_manage", map[string]any{
		"action":      "retire",
		"template_id": "development.contract",
	}); err == nil {
		t.Fatal("expected removed retire action to fail")
	}
}

func TestCentralWorkflowTemplateManageActionEnumHasNoRetire(t *testing.T) {
	defs := centralToolDefinitionsByName(t)
	props := contractSchemaProperties(t, defs["workflow_template_manage"].InputSchema)
	action, _ := props["action"].(map[string]any)
	got, _ := action["enum"].([]string)
	want := []string{"publish", "delete", "list", "get", "get_many", "match", "vector_index"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("action enum=%v want=%v", got, want)
	}
}
