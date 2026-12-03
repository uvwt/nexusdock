package agentdock

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	protocol "github.com/uvwt/agentdock-protocol"
)

// runtimeRequestTimeout 与 AgentDock direct Runtime API 保持同样的 8 秒边界；
// 调用方已有更短 deadline 时不会被延长。
const runtimeRequestTimeout = 8 * time.Second

// runtimeHealthTimeout 是按需节点健康快照的专用硬超时：
// 快照仅供设备页轻量展示，不能拖累连接保活或让页面长时间悬挂。
const runtimeHealthTimeout = 2 * time.Second

// ErrBridgeUnavailable 表示 Nexus 没有装配 AgentDock 连接服务（未启用节点功能），而不是某个节点离线。
var ErrBridgeUnavailable = errors.New("AgentDock 节点连接服务不可用")
var ErrRuntimeDiagnosticsUnsupported = errors.New("AgentDock Runtime 不支持远程运行诊断")
var ErrRuntimeHealthUnsupported = errors.New("AgentDock Runtime 不支持按需节点健康快照")
var ErrRuntimeRequestUnsupported = errors.New("目标节点不支持 AgentDock Runtime API")

// NodeLookupError 表示读取 Nexus 节点库失败（区别于节点不存在）。
type NodeLookupError struct{ Err error }

func (e *NodeLookupError) Error() string { return "查询 AgentDock 节点失败: " + e.Err.Error() }
func (e *NodeLookupError) Unwrap() error { return e.Err }

// invokeRuntime 执行一次 Runtime API 调用并返回上游原始 JSON 对象。
// 所有类型化 Runtime 方法都经过这里，统一处理节点存在性、超时与 Bridge 消息封装。
// Hub 为 nil 或节点表为 nil 时返回 ErrBridgeUnavailable，保持与"未启用节点功能"的服务器行为一致。
func (h *Hub) invokeRuntime(ctx context.Context, nodeID, method, path string, query url.Values, body []byte) (map[string]any, error) {
	if h == nil || h.store == nil {
		return nil, ErrBridgeUnavailable
	}
	requestCtx, cancel := context.WithTimeout(ctx, runtimeRequestTimeout)
	defer cancel()
	node, err := h.store.Get(requestCtx, nodeID)
	if err != nil {
		if errors.Is(err, ErrNodeNotFound) {
			return nil, err
		}
		return nil, &NodeLookupError{Err: err}
	}
	// 显式参与 bridge.capabilities.v1 协商但未声明 runtime.request 的窄能力节点（如手机端）
	// 不存在 AgentDock 桌面 Runtime API；在线优先以实时握手为准，离线回退已持久化的能力快照，
	// 避免发起必然失败的远端调用，也避免离线手机节点被误判为“上线后即可使用桌面 Runtime”。
	bridgeCapabilities := node.BridgeCapabilities
	if hello, online := h.OnlineHello(nodeID); online {
		bridgeCapabilities = hello.BridgeCapabilities
	}
	if !SupportsBridgeCapability(bridgeCapabilities, protocol.RuntimeRequestCapability) {
		return nil, ErrRuntimeRequestUnsupported
	}
	arguments := map[string]any{"method": method, "path": path}
	if len(query) > 0 {
		arguments["query"] = query
	}
	if len(body) > 0 {
		arguments["body"] = json.RawMessage(body)
	}
	return h.Invoke(requestCtx, nodeID, protocol.OperationRuntimeRequest, arguments)
}

// RuntimeTasks 拉取节点任务列表并解析为 DTO；limit 由 Nexus 侧 UI 约束（最大 200）。
func normalizeRuntimeDiagnosticsError(err error) error {
	var remote *RemoteError
	// 旧版 AgentDock 根本没有 /internal/runtime/diagnostics 路由，只会从固定的
	// Runtime request 路径返回通用 NOT_FOUND；新版则返回 DIAGNOSTICS_UNSUPPORTED。
	// 这里的调用 path 是常量，因此该 NOT_FOUND 可以安全解释为“版本不支持”。
	if errors.As(err, &remote) && remote.Category == "not_found" &&
		(remote.Code == "NOT_FOUND" || remote.Code == "DIAGNOSTICS_UNSUPPORTED") {
		return ErrRuntimeDiagnosticsUnsupported
	}
	return err
}

func (h *Hub) RuntimeDiagnostics(ctx context.Context, nodeID string) ([]RuntimeDiagnosticCall, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, "GET", "/internal/runtime/diagnostics", nil, nil)
	if err != nil {
		return nil, normalizeRuntimeDiagnosticsError(err)
	}
	return parseRuntimeDiagnostics(nodeID, payload)
}

func normalizeRuntimeHealthError(err error) error {
	var remote *RemoteError
	// 旧版 AgentDock 没有 /internal/runtime/health 路由，会返回通用 NOT_FOUND；
	// 新版在未挂载健康采集器或窄能力运行时返回 HEALTH_UNSUPPORTED，统一映射为“版本不支持”。
	if errors.As(err, &remote) && remote.Category == "not_found" &&
		(remote.Code == "NOT_FOUND" || remote.Code == "HEALTH_UNSUPPORTED") {
		return ErrRuntimeHealthUnsupported
	}
	return err
}

// RuntimeHealth 按需透传 AgentDock 的节点健康快照（GET /internal/runtime/health）。
// 服务端不落库也不加服务端内存缓存，并强制收敛在 2 秒超时内，老版本/超时节点由调用方优雅降级。
func (h *Hub) RuntimeHealth(ctx context.Context, nodeID string, force bool) (RuntimeNodeHealth, error) {
	healthCtx, cancel := context.WithTimeout(ctx, runtimeHealthTimeout)
	defer cancel()
	var query url.Values
	if force {
		query = url.Values{"force": []string{"true"}}
	}
	payload, err := h.invokeRuntime(healthCtx, nodeID, http.MethodGet, "/internal/runtime/health", query, nil)
	if err != nil {
		return RuntimeNodeHealth{}, normalizeRuntimeHealthError(err)
	}
	return parseRuntimeHealth(nodeID, payload)
}

func (h *Hub) RuntimeOverview(ctx context.Context, nodeID string) (RuntimeOverview, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/overview", nil, nil)
	if err == nil {
		return parseRuntimeOverview(nodeID, payload)
	}
	var remote *RemoteError
	if !errors.As(err, &remote) || remote.Category != "not_found" || remote.Code != "NOT_FOUND" {
		return RuntimeOverview{}, err
	}

	// 旧版 AgentDock 没有轻量 overview。只对明确的 NOT_FOUND 回退旧契约。
	// 四份旧明细彼此独立，必须并发读取；否则旧设备会继续叠加四次远程往返，
	// 甚至还多出前面的能力探测延迟。
	var (
		tasks     []RuntimeTaskSummary
		taskErr   error
		skills    []RuntimeSkillSummary
		skillErr  error
		servers   []RuntimeMCPServerSummary
		mcpErr    error
		plugins   []RuntimePluginSummary
		pluginErr error
		wg        sync.WaitGroup
	)
	wg.Add(4)
	go func() {
		defer wg.Done()
		tasks, taskErr = h.RuntimeTasks(ctx, nodeID, 200)
	}()
	go func() {
		defer wg.Done()
		skills, skillErr = h.RuntimeSkills(ctx, nodeID)
	}()
	go func() {
		defer wg.Done()
		servers, mcpErr = h.RuntimeMCPServers(ctx, nodeID)
	}()
	go func() {
		defer wg.Done()
		plugins, pluginErr = h.RuntimePlugins(ctx, nodeID)
	}()
	wg.Wait()

	if taskErr != nil {
		return RuntimeOverview{}, taskErr
	}
	if skillErr != nil {
		return RuntimeOverview{}, skillErr
	}
	if mcpErr != nil {
		return RuntimeOverview{}, mcpErr
	}
	counts := RuntimeOverviewTaskCounts{}
	recentCutoff := time.Now().UTC().Add(-24 * time.Hour)
	for _, task := range tasks {
		switch task.Status {
		case "active":
			counts.Active++
			if updatedAt, parseErr := time.Parse(time.RFC3339Nano, strings.TrimSpace(task.UpdatedAt)); parseErr == nil && !updatedAt.Before(recentCutoff) {
				counts.ActiveRecent24H++
			}
		case "completed":
			counts.Completed++
		case "blocked":
			counts.Blocked++
		}
	}
	return RuntimeOverview{
		Tasks:   counts,
		Skills:  RuntimeOverviewCount{Count: len(skills)},
		Plugins: RuntimeOverviewPluginCount{Count: len(plugins), Available: pluginErr == nil},
		MCP:     RuntimeOverviewCount{Count: len(servers)},
	}, nil
}

func (h *Hub) RuntimeTasks(ctx context.Context, nodeID string, limit int) ([]RuntimeTaskSummary, error) {
	query := url.Values{}
	if limit > 0 {
		query.Set("limit", strconv.Itoa(limit))
	}
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/tasks", query, nil)
	if err != nil {
		return nil, err
	}
	return parseRuntimeTaskList(nodeID, payload)
}

// RuntimeTask 读取单个任务的完整状态。
func (h *Hub) RuntimeTask(ctx context.Context, nodeID, taskID string) (RuntimeTaskDetail, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/tasks/"+url.PathEscape(taskID), nil, nil)
	if err != nil {
		return RuntimeTaskDetail{}, err
	}
	return parseRuntimeTaskDetail(nodeID, taskID, payload)
}

// RuntimeDeleteTask 删除指定任务并返回确认结果。
func (h *Hub) RuntimeDeleteTask(ctx context.Context, nodeID, taskID string) (RuntimeTaskDeleteResult, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodDelete, "/internal/runtime/tasks/"+url.PathEscape(taskID), nil, nil)
	if err != nil {
		return RuntimeTaskDeleteResult{}, err
	}
	return parseRuntimeTaskDeleteResult(nodeID, taskID, payload)
}

// RuntimeSkills 列出节点上已安装的 Skill。
func (h *Hub) RuntimeSkills(ctx context.Context, nodeID string) ([]RuntimeSkillSummary, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/skills", nil, nil)
	if err != nil {
		return nil, err
	}
	return parseRuntimeSkillList(nodeID, payload)
}

// RuntimeSkill 读取单个 Skill 的详情与文件清单。
// 第二个返回值是上游原始响应 JSON，供 UI 的“原始响应”调试面板透传展示。
func (h *Hub) RuntimeSkill(ctx context.Context, nodeID, skillID, skillRef string) (RuntimeSkillDetail, json.RawMessage, error) {
	query := url.Values{}
	if strings.TrimSpace(skillRef) != "" {
		query.Set("skill_ref", strings.TrimSpace(skillRef))
	}
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/skills/"+url.PathEscape(skillID), query, nil)
	if err != nil {
		return RuntimeSkillDetail{}, nil, err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return RuntimeSkillDetail{}, nil, fmt.Errorf("编码 AgentDock Skill 详情原始响应: %w", err)
	}
	detail, err := parseRuntimeSkillDetail(nodeID, skillID, payload)
	if err != nil {
		return RuntimeSkillDetail{}, nil, err
	}
	return detail, raw, nil
}

// RuntimeSkillFile 读取 Skill 包内的文本文件内容。
func (h *Hub) RuntimeSkillFile(ctx context.Context, nodeID, skillID, skillRef, filePath string) (RuntimeSkillFileContent, error) {
	query := url.Values{}
	if strings.TrimSpace(skillRef) != "" {
		query.Set("skill_ref", strings.TrimSpace(skillRef))
	}
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/skills/"+skillID+"/files/"+filePath, query, nil)
	if err != nil {
		return RuntimeSkillFileContent{}, err
	}
	return parseRuntimeSkillFile(nodeID, payload)
}

// RuntimeMCPServers 列出节点上注册的动态 MCP 服务。
func (h *Hub) RuntimeMCPServers(ctx context.Context, nodeID string) ([]RuntimeMCPServerSummary, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/mcp", nil, nil)
	if err != nil {
		return nil, err
	}
	return parseRuntimeMCPServers(nodeID, payload)
}

// RuntimeMCPServer 读取单个动态 MCP 服务的连接摘要与配置。
func (h *Hub) RuntimeMCPServer(ctx context.Context, nodeID, name string) (RuntimeMCPServerDetail, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodGet, "/internal/runtime/mcp/"+url.PathEscape(name), nil, nil)
	if err != nil {
		return RuntimeMCPServerDetail{}, err
	}
	return parseRuntimeMCPServerDetail(nodeID, name, payload)
}

// RuntimeMCPEnvironment 读取 MCP 隔离环境的变量名元数据。
func (h *Hub) RuntimeMCPEnvironment(ctx context.Context, nodeID, name string) ([]RuntimeMCPEnvEntry, error) {
	request, err := json.Marshal(map[string]any{"action": "env_list", "name": name})
	if err != nil {
		return nil, fmt.Errorf("编码 MCP env_list 请求: %w", err)
	}
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodPost, "/internal/runtime/mcp", nil, request)
	if err != nil {
		return nil, err
	}
	return parseRuntimeMCPEnvironment(nodeID, name, payload)
}

// RuntimeMCPManage 转发动态 MCP 管理操作。
// 响应形状随 action 不同而不同，Nexus 不解读其内容，因此以 map 形式透传给 UI；
// 仅强制删除顶层 value 字段——AgentDock 正常不会回显密钥值，这里兜底防止上游契约回归造成泄露。
func (h *Hub) RuntimeMCPManage(ctx context.Context, nodeID string, request json.RawMessage) (map[string]any, error) {
	payload, err := h.invokeRuntime(ctx, nodeID, http.MethodPost, "/internal/runtime/mcp", nil, request)
	if err != nil {
		return nil, err
	}
	delete(payload, "value")
	return payload, nil
}

// RuntimeMCPOAuthCallback 把 OAuth Provider 回到 Nexus 的一次性 code/state 原样投递给
// 目标 AgentDock。Nexus 不保存 PKCE verifier、access token 或 refresh token；真正的
// token exchange 仍只发生在节点本地。
func (h *Hub) RuntimeMCPOAuthCallback(ctx context.Context, nodeID string, callback RuntimeMCPOAuthCallback) error {
	body, err := json.Marshal(callback)
	if err != nil {
		return fmt.Errorf("编码 Remote MCP OAuth callback: %w", err)
	}
	_, err = h.invokeRuntime(ctx, nodeID, http.MethodPost, "/internal/runtime/mcp/oauth/callback", nil, body)
	return err
}
