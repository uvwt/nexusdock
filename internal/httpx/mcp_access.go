package httpx

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/jsonrpc"
	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/uvwt/nexusdock/internal/auth"
)

const (
	mcpPermissionDenied     = "TOOL_PERMISSION_DENIED"
	mcpPermissionDeniedCode = -32001
)

type mcpAccessLevelKey struct{}

// withMCPAccessLevel 将已鉴权的 MCP 访问档位写入请求上下文。
// 遇到非空非法值时按 readonly 收缩，避免脏状态意外放宽成完全访问。
func withMCPAccessLevel(ctx context.Context, level string) context.Context {
	trimmed := strings.TrimSpace(level)
	if trimmed == "" {
		return context.WithValue(ctx, mcpAccessLevelKey{}, auth.MCPAccessFull)
	}
	normalized, ok := auth.NormalizeMCPAccessLevel(trimmed)
	if !ok {
		normalized = auth.MCPAccessReadOnly
	}
	return context.WithValue(ctx, mcpAccessLevelKey{}, normalized)
}

func mcpAccessLevelFrom(ctx context.Context) string {
	if ctx == nil {
		return auth.MCPAccessFull
	}
	level, ok := ctx.Value(mcpAccessLevelKey{}).(string)
	if !ok || strings.TrimSpace(level) == "" {
		return auth.MCPAccessFull
	}
	normalized, valid := auth.NormalizeMCPAccessLevel(level)
	if !valid {
		return auth.MCPAccessReadOnly
	}
	return normalized
}

type mcpPermissionError struct {
	tool   string
	action string
}

func (e *mcpPermissionError) Error() string {
	if e.action == "" {
		return mcpPermissionDenied + ": readonly MCP access cannot call " + e.tool
	}
	return mcpPermissionDenied + ": readonly MCP access cannot call " + e.tool + " action=" + e.action
}

// mcpToolAccessMiddleware 在 MCP SDK 协议分发层执行两档权限边界：
// - full：完全透传，保持存量客户端与老行为零变化；
// - readonly：tools/list 过滤掉所有写工具与未知工具；tools/call 在真正执行或路由到远端节点前拦截写调用。
// 挂在 SDK receiving middleware 而不是 HTTP body 劫持层，可以稳定覆盖单请求、批处理和流式响应。
func mcpToolAccessMiddleware(next mcpsdk.MethodHandler) mcpsdk.MethodHandler {
	return func(ctx context.Context, method string, req mcpsdk.Request) (mcpsdk.Result, error) {
		if mcpAccessLevelFrom(ctx) != auth.MCPAccessReadOnly {
			return next(ctx, method, req)
		}
		switch method {
		case "tools/list":
			result, err := next(ctx, method, req)
			if err != nil {
				return result, err
			}
			listResult, ok := result.(*mcpsdk.ListToolsResult)
			if !ok || listResult == nil {
				return result, nil
			}
			filtered := make([]*mcpsdk.Tool, 0, len(listResult.Tools))
			for _, tool := range listResult.Tools {
				if tool != nil && mcpReadonlyToolVisible(tool.Name) {
					filtered = append(filtered, tool)
				}
			}
			copied := *listResult
			copied.Tools = filtered
			return &copied, nil

		case "tools/call":
			var name string
			var raw json.RawMessage
			if callReq, ok := req.(*mcpsdk.CallToolRequest); ok && callReq != nil && callReq.Params != nil {
				name = strings.TrimSpace(callReq.Params.Name)
				raw = callReq.Params.Arguments
			}
			if err := authorizeMCPToolCall(ctx, name, raw); err != nil {
				return nil, &jsonrpc.Error{Code: mcpPermissionDeniedCode, Message: err.Error()}
			}
		}
		return next(ctx, method, req)
	}
}

// authorizeMCPToolCall 是服务端强校验：从原始 JSON 参数提取 action 后按默认拒绝白名单校验。
func authorizeMCPToolCall(ctx context.Context, name string, raw json.RawMessage) error {
	if mcpAccessLevelFrom(ctx) != auth.MCPAccessReadOnly {
		return nil
	}
	return authorizeMCPToolAction(ctx, name, mcpToolAction(raw))
}

// authorizeMCPToolAction 在节点调用与中央工具入口复用，作为协议中间件之外的纵深防御。
func authorizeMCPToolAction(ctx context.Context, name, action string) error {
	if mcpAccessLevelFrom(ctx) != auth.MCPAccessReadOnly {
		return nil
	}
	normalizedName := strings.TrimSpace(name)
	normalizedAction := strings.ToLower(strings.TrimSpace(action))
	if mcpReadonlyToolAllowed(normalizedName, normalizedAction) {
		return nil
	}
	return &mcpPermissionError{tool: normalizedName, action: normalizedAction}
}

// mcpReadonlyToolVisible 决定 readonly 客户端在 tools/list 中能看到哪些工具。
// workflow_template_manage 与 task_manage 同时包含读写 action，因此在列表中保留，
// 写 action 由 tools/call 服务端强校验拒绝。
func mcpReadonlyToolVisible(name string) bool {
	switch name {
	case "workflow_template_manage", "task_manage":
		return true
	default:
		return mcpReadonlyToolAllowed(name, "")
	}
}

// mcpReadonlyToolAllowed 采用默认拒绝（default-deny）只读白名单。
// 任何未显式列出的工具（含未来新增写工具、间接调用工具和未知工具）默认拒绝。
func mcpReadonlyToolAllowed(name, action string) bool {
	switch name {
	case "agentdock_context", "recall_search", "recall_read",
		"workspace_context", "read_file", "list_dir", "search_text",
		"session_observe", "view_image",
		"mcp_tool_search", "mcp_tool_inspect", "node_tool_search":
		return true
	case "workflow_template_manage":
		switch action {
		case "list", "get", "get_many", "match", "vector_index":
			return true
		default:
			return false
		}
	case "task_manage":
		return action == "list" || action == "get"
	default:
		return false
	}
}

func mcpToolAction(raw json.RawMessage) string {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return ""
	}
	var payload struct {
		Action string `json:"action"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(payload.Action))
}
