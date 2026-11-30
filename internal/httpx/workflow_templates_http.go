package httpx

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/uvwt/nexusdock/internal/workflow"
)

// registerWorkflowTemplateRoutes 挂载 Workflow 模板 REST 端点。
// 注册表业务（单文件存储、覆盖保存、直接删除、向量索引、match）都在
// internal/workflow.Registry，这里只做 JSON/HTTP 映射以及老 AgentDock 节点的薄兼容。
func (s *Server) registerWorkflowTemplateRoutes(r chi.Router) {
	r.Get("/v1/workflow-templates", s.workflowTemplatesList)
	r.Post("/v1/workflow-templates/publish", s.workflowTemplatePublish)
	r.Post("/v1/workflow-templates/match", s.workflowTemplatesMatch)
	r.Post("/v1/workflow-templates/reindex", s.workflowTemplatesReindex)
	r.Get("/v1/workflow-templates/vector-index", s.workflowTemplateVectorIndexRead)
	r.Get("/v1/workflow-templates/{templateID}", s.workflowTemplateRead)
	r.Delete("/v1/workflow-templates/{templateID}", s.workflowTemplateDelete)
	// 老 AgentDock 设备端薄兼容路由：忽略 version 并直接映射到单活模板的读取/删除，
	// 避免未升级的老节点报错。
	r.Get("/v1/workflow-templates/{templateID}/{version}", s.workflowTemplateReadLegacy)
	r.Post("/v1/workflow-templates/{templateID}/{version}/retire", s.workflowTemplateRetireLegacy)
}

// writeWorkflowOperationError 把注册表业务错误映射为 HTTP 响应；
// 非业务错误按注册表整体失败（409）处理，与既有行为一致。
func writeWorkflowOperationError(w http.ResponseWriter, err error) {
	var operationErr *workflow.OperationError
	if errors.As(err, &operationErr) {
		status := http.StatusConflict
		switch operationErr.Code {
		case "INVALID_WORKFLOW_TEMPLATE":
			status = http.StatusBadRequest
		case "WORKFLOW_TEMPLATE_NOT_FOUND":
			status = http.StatusNotFound
		}
		writeError(w, status, operationErr.Code, operationErr.Error())
		return
	}
	writeError(w, http.StatusConflict, "WORKFLOW_REGISTRY_FAILED", err.Error())
}

func (s *Server) workflowTemplatePublish(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Template json.RawMessage `json:"template"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if len(req.Template) == 0 || string(req.Template) == "null" {
		writeError(w, http.StatusBadRequest, "INVALID_WORKFLOW_TEMPLATE", "template is required")
		return
	}
	// 容忍旧客户端携带 version/status/retired_at 等历史字段并严格拒绝其他未知字段。
	template, err := workflow.DecodeTemplateStrict(req.Template)
	if err != nil {
		writeError(w, http.StatusBadRequest, "INVALID_JSON", err.Error())
		return
	}
	result, err := s.executeWorkflowTemplatePublish(template)
	if err != nil {
		writeWorkflowOperationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "template": result.Template, "template_summary": result.Summary, "source": "nexus-registry",
	})
}

func (s *Server) workflowTemplateRead(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("templateID")
	if !workflow.ValidToken(id) {
		writeError(w, http.StatusBadRequest, "INVALID_WORKFLOW_TEMPLATE", "template id is invalid")
		return
	}
	result, err := s.executeWorkflowTemplateGet(id)
	if err != nil {
		writeWorkflowOperationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "template": result.Template, "template_summary": result.Summary, "source": "nexus-registry",
	})
}

func (s *Server) workflowTemplateDelete(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("templateID")
	if !workflow.ValidToken(id) {
		writeError(w, http.StatusBadRequest, "INVALID_WORKFLOW_TEMPLATE", "template id is invalid")
		return
	}
	result, err := s.executeWorkflowTemplateDelete(id)
	if err != nil {
		writeWorkflowOperationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "deleted": true, "template_id": result.Template.ID,
		"template": result.Template, "template_summary": result.Summary, "source": "nexus-registry",
	})
}

// workflowTemplateReadLegacy 兼容老 AgentDock 的 /{templateID}/{version} 路径：
// 忽略 version 参数，返回当前模板并附带 version="1" 与 status="active" 占位，
// 满足老客户端 taskstate.Template 与 validation.go 的非空校验。
func (s *Server) workflowTemplateReadLegacy(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("templateID")
	version := r.PathValue("version")
	if !workflow.ValidToken(id) || !workflow.ValidToken(version) {
		writeError(w, http.StatusBadRequest, "INVALID_WORKFLOW_TEMPLATE", "template id or version is invalid")
		return
	}
	result, err := s.executeWorkflowTemplateGet(id)
	if err != nil {
		writeWorkflowOperationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"template":         workflowTemplateLegacyCompatPayload(result.Template, "active"),
		"template_summary": result.Summary,
		"source":           "nexus-registry",
	})
}

// workflowTemplateRetireLegacy 兼容老 AgentDock 的 /{templateID}/{version}/retire 路径：
// 直接删除该模板并返回带 version="1" / status="retired" 的兼容结构。
func (s *Server) workflowTemplateRetireLegacy(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("templateID")
	version := r.PathValue("version")
	if !workflow.ValidToken(id) || !workflow.ValidToken(version) {
		writeError(w, http.StatusBadRequest, "INVALID_WORKFLOW_TEMPLATE", "template id or version is invalid")
		return
	}
	result, err := s.executeWorkflowTemplateDelete(id)
	if err != nil {
		writeWorkflowOperationError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"deleted":          true,
		"template_id":      result.Template.ID,
		"template":         workflowTemplateLegacyCompatPayload(result.Template, "retired"),
		"template_summary": result.Summary,
		"source":           "nexus-registry",
	})
}

func (s *Server) workflowTemplatesList(w http.ResponseWriter, r *http.Request) {
	// 忽略已移除的 ?status=... 查询参数，始终返回全部当前有效模板；
	// 当老 AgentDock 显式带 ?status= 时在 templates 视图补充 version="1"/status="active" 占位以保证薄兼容。
	legacyStatusQuery := strings.TrimSpace(r.URL.Query().Get("status"))
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

	result, err := s.executeWorkflowTemplateList()
	if err != nil {
		writeError(w, http.StatusConflict, "WORKFLOW_LIST_FAILED", err.Error())
		return
	}
	summaries := make([]workflowTemplateSummary, 0, len(result.Summaries))
	for _, item := range result.Summaries {
		if query != "" && !templateSummaryMatches(item, query) {
			continue
		}
		summaries = append(summaries, item)
	}
	templatesPayload := workflowTemplateCompactList(result.Templates)
	if legacyStatusQuery != "" {
		templatesPayload = workflowTemplateLegacyCompatList(result.Templates)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "items": summaries, "templates": templatesPayload,
		"count": len(summaries), "root": s.workflowRegistry.Root(),
		"source": "nexus-registry",
	})
}

func (s *Server) workflowTemplatesMatch(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Goal   string `json:"goal"`
		Device string `json:"device"`
		Type   string `json:"type"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	result, err := s.executeWorkflowTemplateMatch(r.Context(), req.Goal, req.Device, req.Type)
	if err != nil {
		writeError(w, http.StatusConflict, "WORKFLOW_MATCH_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) workflowTemplatesReindex(w http.ResponseWriter, r *http.Request) {
	result, err := s.workflowRegistry.ReindexVectors(r.Context(), s.workflowAIConfig())
	if err != nil {
		writeError(w, http.StatusConflict, "WORKFLOW_REINDEX_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "source": "nexus-registry", "count": result.Count, "vector_search_enabled": true, "vector_index_status": workflow.VectorIndexReady, "embedding_model": result.Model, "dimension": result.Dimension, "index_path": result.IndexPath})
}

func (s *Server) workflowTemplateVectorIndexRead(w http.ResponseWriter, r *http.Request) {
	result, err := s.executeWorkflowTemplateVectorIndex()
	if err != nil {
		writeError(w, http.StatusConflict, "WORKFLOW_VECTOR_INDEX_INVALID", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// workflowAIConfig 把运行期可变的 AI 设置映射成 workflow 包需要的 embedding 子集。
// 设置可能随时通过设置页更新，因此每次请求都重新读取而不是启动时固定。
func (s *Server) workflowAIConfig() workflow.AIConfig {
	cfg := s.runtimeAI.currentConfig()
	return workflow.AIConfig{
		Enabled: cfg.EmbeddingEnabled, Endpoint: cfg.EmbeddingEndpoint, Model: cfg.EmbeddingModel,
		APIKey: cfg.EmbeddingAPIKey, Timeout: cfg.EmbeddingTimeout,
	}
}
