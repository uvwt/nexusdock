package httpx

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/uvwt/nexusdock/internal/workflow"
)

// workflowTemplateSummary 是模板在 HTTP/MCP 响应里的展示视图：
// 在业务模板之上补充文件名、相对路径与文件元数据，方便前端直接渲染列表。
type workflowTemplateSummary struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Description string    `json:"description,omitempty"`
	FileName    string    `json:"file_name"`
	Path        string    `json:"path"`
	SizeBytes   int64     `json:"size_bytes"`
	UpdatedAt   time.Time `json:"updated_at"`
	StepCount   int       `json:"step_count"`
	Keywords    []string  `json:"keywords,omitempty"`
}

func (s *Server) workflowTemplateSummary(t workflow.Template) workflowTemplateSummary {
	summary := workflowTemplateSummaryFromTemplate(t)
	s.attachWorkflowTemplateFileMetadata(&summary)
	return summary
}

func workflowTemplateSummaryFromTemplate(t workflow.Template) workflowTemplateSummary {
	fileName := t.ID + ".json"
	updatedAt := time.Time{}
	if t.UpdatedAt != nil && !t.UpdatedAt.IsZero() {
		updatedAt = t.UpdatedAt.UTC()
	} else if t.PublishedAt != nil && !t.PublishedAt.IsZero() {
		updatedAt = t.PublishedAt.UTC()
	}
	return workflowTemplateSummary{
		ID:          t.ID,
		Title:       firstNonEmptyString(t.Title, t.ID),
		Description: t.Description,
		FileName:    fileName,
		Path:        filepath.ToSlash(filepath.Join("workflow-templates", "published", fileName)),
		UpdatedAt:   updatedAt,
		StepCount:   len(t.Steps),
		Keywords:    t.Match.Keywords,
	}
}

func (s *Server) attachWorkflowTemplateFileMetadata(summary *workflowTemplateSummary) {
	if summary == nil || summary.ID == "" {
		return
	}
	summary.Path = filepath.ToSlash(filepath.Join("workflow-templates", "published", summary.FileName))
	info, err := os.Stat(s.workflowRegistry.PublishedFilePath(summary.ID))
	if err != nil {
		return
	}
	summary.SizeBytes = info.Size()
	summary.UpdatedAt = info.ModTime().UTC()
}

func templateSummaryMatches(summary workflowTemplateSummary, query string) bool {
	haystack := strings.ToLower(strings.Join([]string{summary.ID, summary.Title, summary.Description, summary.FileName}, " "))
	if strings.Contains(haystack, query) {
		return true
	}
	for _, keyword := range summary.Keywords {
		if strings.Contains(strings.ToLower(keyword), query) {
			return true
		}
	}
	return false
}

func sortWorkflowTemplates(items []workflowTemplateSummary) {
	sort.Slice(items, func(i, j int) bool {
		return items[i].ID < items[j].ID
	})
}

// workflowTemplateCompactList 是列表响应里的紧凑模板视图，字段是模板的业务字段全集。
func workflowTemplateCompactList(templates []workflow.Template) []map[string]any {
	out := make([]map[string]any, 0, len(templates))
	for _, t := range templates {
		out = append(out, map[string]any{
			"id":                    t.ID,
			"title":                 t.Title,
			"description":           t.Description,
			"match":                 t.Match,
			"completion_conditions": t.CompletionConditions,
			"steps":                 t.Steps,
			"step_count":            len(t.Steps),
			"hash":                  t.Hash,
			"published_at":          t.PublishedAt,
			"updated_at":            t.UpdatedAt,
		})
	}
	return out
}

// workflowTemplateLegacyCompatList 为未升级的老 AgentDock 设备节点（GET /v1/workflow-templates?status=active）
// 补充 version: "1" 与 status: "active" 兼容占位，避免老节点解析版本或校验 active 失败。
func workflowTemplateLegacyCompatList(templates []workflow.Template) []map[string]any {
	out := workflowTemplateCompactList(templates)
	for i := range out {
		out[i]["version"] = workflow.CompatTemplateVersion
		out[i]["status"] = "active"
	}
	return out
}

// workflowTemplateLegacyCompatPayload 为老 AgentDock 版本路径（/{templateID}/{version} 与 /{templateID}/{version}/retire）
// 构造包含 version/status 兼容占位的模板对象，满足老客户端 taskstate.Template 与 validation.go 的非空校验。
func workflowTemplateLegacyCompatPayload(t workflow.Template, status string) map[string]any {
	payload := map[string]any{
		"id":                    t.ID,
		"version":               workflow.CompatTemplateVersion,
		"title":                 t.Title,
		"status":                status,
		"completion_conditions": t.CompletionConditions,
		"steps":                 t.Steps,
	}
	if t.Description != "" {
		payload["description"] = t.Description
	}
	if len(t.Match.Keywords) > 0 || len(t.Match.Devices) > 0 || t.Match.Type != "" {
		payload["match"] = t.Match
	}
	if t.AllowLongTemplate {
		payload["allow_long_template"] = true
	}
	if t.LongTemplateReason != "" {
		payload["long_template_reason"] = t.LongTemplateReason
	}
	if t.Hash != "" {
		payload["hash"] = t.Hash
	}
	if t.PublishedAt != nil {
		payload["published_at"] = t.PublishedAt
	}
	if t.UpdatedAt != nil {
		payload["updated_at"] = t.UpdatedAt
	}
	return payload
}
