package httpx

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	mcpsdk "github.com/modelcontextprotocol/go-sdk/mcp"
	protocol "github.com/uvwt/agentdock-protocol"
	"github.com/uvwt/agentdock-protocol/mcpapps"
	"github.com/uvwt/nexusdock/internal/agentdock"
)

type nexusOwnedMCPApp struct {
	URI         string
	View        string
	Title       string
	Description string
}

var nexusOwnedMCPApps = []nexusOwnedMCPApp{
	{URI: protocol.ContextUIResourceURI, View: "agentdock_context", Title: "NexusDock context", Description: "NexusDock fleet context and shared capability view."},
	{URI: protocol.RecallUIResourceURI, View: "recall", Title: "NexusDock Recall", Description: "NexusDock Recall write result view."},
	{URI: protocol.WorkflowUIResourceURI, View: "workflow", Title: "NexusDock workflow", Description: "NexusDock workflow template match view."},
}

func nexusOwnedMCPAppByURI(uri string) (nexusOwnedMCPApp, bool) {
	for _, app := range nexusOwnedMCPApps {
		if app.URI == uri {
			return app, true
		}
	}
	return nexusOwnedMCPApp{}, false
}

func (s *Server) syncMCPAppResources() {
	if s == nil || s.mcp == nil || s.mcp.server == nil {
		return
	}

	desired, err := s.publishedMCPAppResourceURIs(context.Background())
	s.mcp.resourcesMu.Lock()
	defer s.mcp.resourcesMu.Unlock()
	if s.mcp.resources == nil {
		s.mcp.resources = make(map[string]struct{})
	}
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("同步 AgentDock MCP App resource 目录失败，保留已发布节点资源", "error", err)
		}
		if desired == nil {
			desired = make(map[string]struct{})
		}
		// Nexus 自有 UI 不应受节点目录故障影响；节点目录暂不可读时也保留已经发布的 relay resource。
		for _, app := range nexusOwnedMCPApps {
			desired[app.URI] = struct{}{}
		}
		for uri := range s.mcp.resources {
			if _, local := nexusOwnedMCPAppByURI(uri); !local {
				desired[uri] = struct{}{}
			}
		}
	}

	for uri := range s.mcp.resources {
		if _, ok := desired[uri]; ok {
			continue
		}
		s.mcp.server.RemoveResources(uri)
		delete(s.mcp.resources, uri)
	}
	for _, uri := range sortedMCPAppResourceURIs(desired) {
		if _, ok := s.mcp.resources[uri]; ok {
			continue
		}
		uri := uri
		localApp, local := nexusOwnedMCPAppByURI(uri)
		title := "AgentDock MCP App"
		description := "MCP App resource relayed from a compatible AgentDock node."
		if local {
			title = localApp.Title
			description = localApp.Description
		}
		s.mcp.server.AddResource(&mcpsdk.Resource{
			URI:         uri,
			Name:        mcpAppResourceName(uri),
			Title:       title,
			Description: description,
			MIMEType:    protocol.MCPAppMIMEType,
			Meta:        nexusMCPAppResourceMeta(s.cfg.PublicURL),
		}, func(ctx context.Context, request *mcpsdk.ReadResourceRequest) (*mcpsdk.ReadResourceResult, error) {
			if request == nil || request.Params == nil || request.Params.URI != uri {
				return nil, mcpsdk.ResourceNotFoundError(uri)
			}
			if local {
				return nexusOwnedMCPAppReadResult(localApp, s.cfg.PublicURL), nil
			}
			return s.readPublishedMCPAppResource(ctx, uri)
		})
		s.mcp.resources[uri] = struct{}{}
	}
}

func (s *Server) publishedMCPAppResourceURIs(ctx context.Context) (map[string]struct{}, error) {
	uris := make(map[string]struct{})
	if s == nil || !s.mcpAppsEnabled() {
		return uris, nil
	}
	for _, app := range nexusOwnedMCPApps {
		uris[app.URI] = struct{}{}
	}
	if s.agentDock == nil {
		return uris, nil
	}
	nodes, err := s.agentDock.List(ctx)
	if err != nil {
		return uris, err
	}
	for _, node := range nodes {
		if !node.Enabled {
			continue
		}
		resources, err := s.agentDock.UIResources(ctx, node.ID)
		if err != nil {
			return uris, err
		}
		for _, resource := range resources {
			if _, local := nexusOwnedMCPAppByURI(resource.URI); local {
				continue
			}
			expectedContract, known := protocol.UIResourceContract(resource.URI)
			if !known || resource.Contract != expectedContract || resource.MIMEType != protocol.MCPAppMIMEType {
				continue
			}
			uris[resource.URI] = struct{}{}
		}
	}
	return uris, nil
}

func (s *Server) readPublishedMCPAppResource(ctx context.Context, uri string) (*mcpsdk.ReadResourceResult, error) {
	if app, ok := nexusOwnedMCPAppByURI(uri); ok && s.mcpAppsEnabled() {
		return nexusOwnedMCPAppReadResult(app, s.cfg.PublicURL), nil
	}
	if s.agentDock == nil || s.agentDockHub == nil || !s.mcpAppsEnabled() {
		return nil, mcpsdk.ResourceNotFoundError(uri)
	}
	nodes, err := s.agentDock.List(ctx)
	if err != nil {
		return nil, err
	}
	return s.readMCPAppResourceWithTimeout(ctx, nodes, uri, agentDockNodeInvokeTimeout)
}

func nexusOwnedMCPAppReadResult(app nexusOwnedMCPApp, publicURL string) *mcpsdk.ReadResourceResult {
	return &mcpsdk.ReadResourceResult{Contents: []*mcpsdk.ResourceContents{{
		URI:      app.URI,
		MIMEType: protocol.MCPAppMIMEType,
		Text:     mcpapps.HTML(app.View, app.Title),
		Meta:     nexusMCPAppResourceMeta(publicURL),
	}}}
}

func (s *Server) readMCPAppResourceWithTimeout(ctx context.Context, nodes []agentdock.Node, uri string, leafTimeout time.Duration) (*mcpsdk.ReadResourceResult, error) {
	expectedContract, known := protocol.UIResourceContract(uri)
	if !known {
		return nil, mcpsdk.ResourceNotFoundError(uri)
	}
	foundCompatibleProvider := false
	var lastErr error
	for _, node := range nodes {
		if !node.Enabled {
			continue
		}
		resources, resourceErr := s.agentDock.UIResources(ctx, node.ID)
		if resourceErr != nil {
			lastErr = resourceErr
			continue
		}
		if !nodeProvidesUIResource(resources, uri, expectedContract) {
			continue
		}
		foundCompatibleProvider = true
		if !s.agentDockHub.Online(node.ID) {
			continue
		}
		if !s.nodeSupportsBridgeCapability(ctx, node.ID, protocol.ResourceReadCapability) {
			continue
		}

		leafCtx, cancel := context.WithTimeout(ctx, leafTimeout)
		result, invokeErr := s.agentDockHub.Invoke(leafCtx, node.ID, protocol.OperationResourceRead, map[string]any{"uri": uri})
		cancel()
		if invokeErr != nil {
			if errors.Is(invokeErr, context.DeadlineExceeded) {
				lastErr = errors.New("resource timeout")
			} else {
				lastErr = invokeErr
			}
			continue
		}
		read, decodeErr := decodeNodeMCPAppResource(uri, result, s.cfg.PublicURL)
		if decodeErr != nil {
			lastErr = decodeErr
			continue
		}
		return read, nil
	}
	if !foundCompatibleProvider {
		return nil, fmt.Errorf("MCP App resource %s 没有兼容 contract %s 的 AgentDock provider", uri, expectedContract)
	}
	if lastErr != nil {
		return nil, fmt.Errorf("读取 MCP App resource %s: %w", uri, lastErr)
	}
	return nil, fmt.Errorf("MCP App resource %s 当前没有在线兼容 AgentDock provider", uri)
}

func nodeProvidesUIResource(resources []agentdock.UIResourceCapability, uri, expectedContract string) bool {
	for _, resource := range resources {
		if resource.URI == uri && resource.Contract == expectedContract && resource.MIMEType == protocol.MCPAppMIMEType {
			return true
		}
	}
	return false
}

func decodeNodeMCPAppResource(uri string, result map[string]any, publicURL string) (*mcpsdk.ReadResourceResult, error) {
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, fmt.Errorf("编码节点 MCP App resource: %w", err)
	}
	var read mcpsdk.ReadResourceResult
	if err := json.Unmarshal(encoded, &read); err != nil {
		return nil, fmt.Errorf("解析节点 MCP App resource: %w", err)
	}
	if len(read.Contents) == 0 {
		return nil, fmt.Errorf("节点 MCP App resource %s 内容为空", uri)
	}
	for _, content := range read.Contents {
		if content == nil || content.URI != uri || content.MIMEType != protocol.MCPAppMIMEType || content.Text == "" {
			return nil, fmt.Errorf("节点 MCP App resource %s 返回了无效内容", uri)
		}
		// Resource 由 Nexus 对外提供，不能沿用节点域；ChatGPT 使用的应用域必须是 Nexus 自己的公网 origin。
		content.Meta = nexusMCPAppResourceMeta(publicURL)
	}
	return &read, nil
}

// toolBoundUIResourceURI reads only presentation binding from a published tool descriptor.
// Provider capability is never inferred here; resource.read routing uses persisted ui_resources instead.
func toolBoundUIResourceURI(descriptor agentdock.ToolDescriptor) string {
	ui, ok := descriptor.Meta["ui"].(map[string]any)
	if !ok {
		return ""
	}
	uri, _ := ui["resourceUri"].(string)
	uri = strings.TrimSpace(uri)
	if _, known := protocol.UIResourceContract(uri); !known {
		return ""
	}
	return uri
}

func mcpAppResourceName(uri string) string {
	name := strings.TrimPrefix(uri, protocol.AgentDockUIResourcePrefix)
	name = strings.Trim(strings.ReplaceAll(name, "/", "-"), "-")
	if name == "" {
		return "agentdock-mcp-app"
	}
	return "agentdock-" + name
}

// chatGPTWidgetDomainMetaKey 是 ChatGPT 对 _meta.ui.domain 的专有别名，其他宿主会忽略它。
const chatGPTWidgetDomainMetaKey = "openai/widgetDomain"

// nexusMCPAppResourceMeta 不输出标准字段 ui.domain：它的格式由各宿主自行规定，
// Claude 只接受由连接器 URL 哈希得到的 claudemcpcontent.com 域，收到公网 origin 会拒绝渲染整张卡片。
// /mcp 是无状态端点，读取资源时无法可靠判断宿主，因此公网 origin 只通过 ChatGPT 专有别名提供，
// 对所有客户端返回同一份元数据。
func nexusMCPAppResourceMeta(publicURL string) mcpsdk.Meta {
	meta := mcpsdk.Meta{"ui": map[string]any{
		"csp": map[string]any{
			"connectDomains":  []string{},
			"resourceDomains": []string{},
		},
		"prefersBorder": true,
	}}
	if domain := strings.TrimRight(strings.TrimSpace(publicURL), "/"); domain != "" {
		meta[chatGPTWidgetDomainMetaKey] = domain
	}
	return meta
}

func sortedMCPAppResourceURIs(resources map[string]struct{}) []string {
	uris := make([]string, 0, len(resources))
	for uri := range resources {
		uris = append(uris, uri)
	}
	sort.Strings(uris)
	return uris
}
