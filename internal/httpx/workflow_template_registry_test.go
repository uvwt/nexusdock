package httpx

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/uvwt/nexusdock/internal/config"
	"github.com/uvwt/nexusdock/internal/workflow"
)

func newTestWorkflowRegistry(dataDir string) *workflow.Registry {
	return workflow.NewRegistry(filepath.Join(dataDir, "workflow-templates"))
}

func newTestWorkflowHandler(t *testing.T) http.Handler {
	t.Helper()
	return newTestHandler(t, config.Config{NexusDataDir: t.TempDir()})
}

func TestWorkflowTemplatePublishUpsertAndDeleteRoutes(t *testing.T) {
	handler := newTestWorkflowHandler(t)

	// 1. 发布新模板（不带 version）。
	first := publishWorkflowTemplateValue(t, handler, testWorkflowTemplate("development.demo"))
	if first.Code != http.StatusOK {
		t.Fatalf("publish status=%d body=%s", first.Code, first.Body.String())
	}
	var payload map[string]any
	if err := json.Unmarshal(first.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["ok"] != true {
		t.Fatalf("unexpected publish response: %#v", payload)
	}
	summary, _ := payload["template_summary"].(map[string]any)
	if summary["file_name"] != "development.demo.json" {
		t.Fatalf("expected single file_name=development.demo.json, got %#v", summary)
	}

	// 2. 再次提交同 ID（且兼容携带老 version 字段）应覆盖保存而非返回 409。
	updatedPayload := map[string]any{
		"template": map[string]any{
			"id":                    "development.demo",
			"version":               "9.9.9",
			"status":                "retired",
			"title":                 "Updated demo workflow",
			"description":           "Overwritten directly by id.",
			"completion_conditions": []string{"Updated condition passes."},
			"steps":                 []map[string]any{{"id": "step_verify", "title": "Verify update", "phase": "verify"}},
		},
	}
	raw, err := json.Marshal(updatedPayload)
	if err != nil {
		t.Fatal(err)
	}
	overwrite := doAuthedWorkflowRequest(handler, http.MethodPost, "/v1/workflow-templates/publish", raw)
	if overwrite.Code != http.StatusOK {
		t.Fatalf("overwrite publish status=%d body=%s", overwrite.Code, overwrite.Body.String())
	}

	// 3. 标准单 ID 读取应返回覆盖后的新内容，不暴露 version/status。
	readRec := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates/development.demo", nil)
	if readRec.Code != http.StatusOK {
		t.Fatalf("read status=%d body=%s", readRec.Code, readRec.Body.String())
	}
	var readPayload map[string]any
	if err := json.Unmarshal(readRec.Body.Bytes(), &readPayload); err != nil {
		t.Fatal(err)
	}
	tpl, _ := readPayload["template"].(map[string]any)
	if tpl["title"] != "Updated demo workflow" {
		t.Fatalf("expected overwritten title, got %#v", tpl)
	}
	if _, hasVersion := tpl["version"]; hasVersion {
		t.Fatalf("standard read should not return version: %#v", tpl)
	}

	// 4. 列表忽略 ?status= 参数并返回全部当前模板。
	listRec := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates?status=retired", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	var listPayload map[string]any
	if err := json.Unmarshal(listRec.Body.Bytes(), &listPayload); err != nil {
		t.Fatal(err)
	}
	if listPayload["count"] != float64(1) {
		t.Fatalf("list should ignore status filter and return all current templates: %#v", listPayload)
	}

	// 5. 标准 DELETE 直接删除模板。
	delRec := doAuthedWorkflowRequest(handler, http.MethodDelete, "/v1/workflow-templates/development.demo", nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete status=%d body=%s", delRec.Code, delRec.Body.String())
	}
	afterDel := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates/development.demo", nil)
	if afterDel.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after delete, got %d body=%s", afterDel.Code, afterDel.Body.String())
	}
}

func TestWorkflowTemplateLegacyAgentDockCompatRoutes(t *testing.T) {
	handler := newTestWorkflowHandler(t)
	if rec := publishWorkflowTemplateValue(t, handler, testWorkflowTemplate("development.legacy")); rec.Code != http.StatusOK {
		t.Fatalf("publish status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 老节点通过 GET /v1/workflow-templates?status=active 拉取时，templates 里带 version="1" 与 status="active" 兼容占位。
	listRec := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates?status=active", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("legacy list status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	var listPayload map[string]any
	if err := json.Unmarshal(listRec.Body.Bytes(), &listPayload); err != nil {
		t.Fatal(err)
	}
	templates, _ := listPayload["templates"].([]any)
	if len(templates) != 1 {
		t.Fatalf("legacy list templates=%#v", listPayload)
	}
	first, _ := templates[0].(map[string]any)
	if first["version"] != workflow.CompatTemplateVersion || first["status"] != "active" {
		t.Fatalf("legacy list missing compat version/status: %#v", first)
	}

	// 老节点通过 GET /v1/workflow-templates/{id}/{version} 读取时忽略 version，并返回 version="1"/status="active"。
	readLegacy := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates/development.legacy/1.2.3", nil)
	if readLegacy.Code != http.StatusOK {
		t.Fatalf("legacy read status=%d body=%s", readLegacy.Code, readLegacy.Body.String())
	}
	var readPayload map[string]any
	if err := json.Unmarshal(readLegacy.Body.Bytes(), &readPayload); err != nil {
		t.Fatal(err)
	}
	tpl, _ := readPayload["template"].(map[string]any)
	if tpl["id"] != "development.legacy" || tpl["version"] != workflow.CompatTemplateVersion || tpl["status"] != "active" {
		t.Fatalf("legacy read compat template mismatch: %#v", tpl)
	}

	// 老节点通过 POST /v1/workflow-templates/{id}/{version}/retire 退役时直接删除模板并返回兼容响应。
	retireLegacy := doAuthedWorkflowRequest(handler, http.MethodPost, "/v1/workflow-templates/development.legacy/1.2.3/retire", nil)
	if retireLegacy.Code != http.StatusOK {
		t.Fatalf("legacy retire status=%d body=%s", retireLegacy.Code, retireLegacy.Body.String())
	}
	var retirePayload map[string]any
	if err := json.Unmarshal(retireLegacy.Body.Bytes(), &retirePayload); err != nil {
		t.Fatal(err)
	}
	retiredTpl, _ := retirePayload["template"].(map[string]any)
	if retirePayload["ok"] != true || retirePayload["deleted"] != true || retiredTpl["status"] != "retired" || retiredTpl["version"] != workflow.CompatTemplateVersion {
		t.Fatalf("unexpected legacy retire payload: %#v", retirePayload)
	}

	// 确认文件已被彻底删除。
	after := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates/development.legacy", nil)
	if after.Code != http.StatusNotFound {
		t.Fatalf("expected template deleted after legacy retire, got %d body=%s", after.Code, after.Body.String())
	}
}

func TestWorkflowTemplateLegacyLifecycleRoutesAreRemoved(t *testing.T) {
	handler := newTestWorkflowHandler(t)
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/v1/workflow-templates/drafts"},
		{http.MethodPost, "/v1/workflow-templates/development.demo/1.0.0/approve"},
		{http.MethodPost, "/v1/workflow-templates/development.demo/1.0.0/reject"},
	} {
		rec := doAuthedWorkflowRequest(handler, tc.method, tc.path, []byte(`{}`))
		if rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s %s status=%d body=%s, want 404/405", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}
}

func TestWorkflowTemplateReadRejectsExtraPathSegments(t *testing.T) {
	handler := newTestWorkflowHandler(t)
	rec := doAuthedWorkflowRequest(handler, http.MethodGet, "/v1/workflow-templates/development.demo/1.0.0/extra", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("extra path status=%d body=%s, want 404", rec.Code, rec.Body.String())
	}
}

func publishWorkflowTemplateValue(t *testing.T, handler http.Handler, template workflow.Template) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(map[string]any{"template": template})
	if err != nil {
		t.Fatal(err)
	}
	return doAuthedWorkflowRequest(handler, http.MethodPost, "/v1/workflow-templates/publish", body)
}

func doAuthedWorkflowRequest(handler http.Handler, method, path string, body []byte) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer test-token")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func testWorkflowTemplate(id string) workflow.Template {
	return workflow.Template{
		ID:          id,
		Title:       "Demo workflow " + strings.ReplaceAll(id, ".", " "),
		Description: "Workflow template HTTP route test.",
		Match: workflow.MatchRule{
			Keywords: []string{"demo", id},
			Devices:  []string{"DockMini"},
			Type:     "development",
		},
		CompletionConditions: []string{"Verification checks pass."},
		Steps: []workflow.Step{
			{ID: "verify_demo", Title: "Verify demo workflow", Phase: "verify"},
		},
	}
}
