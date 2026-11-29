package agentdock

import (
	"slices"

	protocol "github.com/uvwt/agentdock-protocol"
)

// SupportsBridgeCapability 统一解释节点的 Bridge capability negotiation。
//
// bridge.capabilities.v1 出现后，节点进入显式协商模式：未声明的可选 operation 一律不支持。
// 没有 marker 的节点是迁移窗口内的 legacy AgentDock v2。历史上 context.local、
// runtime.request 与 resource.read 都是完整 AgentDock 的隐含能力，因此继续视为支持；
// artifact.read 从引入时就是显式 capability，legacy 节点也必须真实声明。
func SupportsBridgeCapability(bridgeCapabilities []string, capability string) bool {
	if slices.Contains(bridgeCapabilities, protocol.CapabilitiesNegotiationCapability) {
		return slices.Contains(bridgeCapabilities, capability)
	}
	switch capability {
	case protocol.ContextLocalCapability, protocol.RuntimeRequestCapability, protocol.ResourceReadCapability:
		return true
	default:
		return slices.Contains(bridgeCapabilities, capability)
	}
}

// SupportsCapability 判断节点当前在线连接是否声明支持指定 Bridge 能力。
// 离线或不存在的节点统一返回 false。
func (h *Hub) SupportsCapability(nodeID, capability string) bool {
	if h == nil {
		return false
	}
	h.mu.RLock()
	connection := h.nodes[nodeID]
	h.mu.RUnlock()
	if connection == nil || !connection.isReady() {
		return false
	}
	return SupportsBridgeCapability(connection.hello.BridgeCapabilities, capability)
}

// OnlineHello 返回当前在线且已就绪节点的最近握手快照。
func (h *Hub) OnlineHello(nodeID string) (Hello, bool) {
	if h == nil {
		return Hello{}, false
	}
	h.mu.RLock()
	connection := h.nodes[nodeID]
	h.mu.RUnlock()
	if connection == nil || !connection.isReady() {
		return Hello{}, false
	}
	return connection.hello, true
}
