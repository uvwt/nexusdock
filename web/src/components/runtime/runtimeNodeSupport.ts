import type { AgentDockNode } from '../../api/generated';

export const BRIDGE_CAPABILITIES_NEGOTIATION = 'bridge.capabilities.v1';
export const BRIDGE_RUNTIME_REQUEST = 'bridge.runtime.request.v1';

type NodePlatformInfo = Pick<AgentDockNode, 'os'>;
type NodeRuntimeCapabilityInfo = Pick<AgentDockNode, 'os' | 'bridge_capabilities'>;
type NodeOfflineAlertInfo = Pick<AgentDockNode, 'enabled' | 'online' | 'os' | 'bridge_capabilities'>;

type RuntimeErrorLike = {
  status?: number;
  code?: string;
  upstreamCode?: string;
};

// 手机端节点（Android / iOS）仅承载移动端能力，且受系统休眠与切网影响，离线属于常态。
export function isPhoneNode(node?: NodePlatformInfo | null): boolean {
  const os = node?.os?.trim().toLowerCase();
  return os === 'android' || os === 'ios';
}

// 判断节点是否支持桌面 AgentDock Runtime API（任务/技能/插件/MCP/诊断/健康快照）。
// 优先遵循 bridge.capabilities.v1 显式协商结果；未携带协商标记的旧版节点默认视为支持，
// 但手机端操作系统仍明确判定为不支持桌面 Runtime。
export function supportsDesktopRuntime(node?: NodeRuntimeCapabilityInfo | null): boolean {
  if (!node) return false;
  const bridgeCapabilities = node.bridge_capabilities;
  if (Array.isArray(bridgeCapabilities) && bridgeCapabilities.includes(BRIDGE_CAPABILITIES_NEGOTIATION)) {
    return bridgeCapabilities.includes(BRIDGE_RUNTIME_REQUEST);
  }
  return !isPhoneNode(node);
}

// 总览“需要处理”只对期望常驻在线的桌面节点离线告警；手机节点等无桌面 Runtime 能力的节点离线不报错。
export function shouldAlertWhenOffline(node?: NodeOfflineAlertInfo | null): boolean {
  if (!node || !node.enabled || node.online) return false;
  return !isPhoneNode(node) && supportsDesktopRuntime(node);
}

// 后端在节点不支持桌面 Runtime API（或具体诊断/健康子能力）时统一返回 HTTP 501。
export function isRuntimeUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as RuntimeErrorLike;
  return (
    candidate.status === 501
    || candidate.code === 'AGENTDOCK_DIAGNOSTICS_UNSUPPORTED'
    || candidate.code === 'AGENTDOCK_HEALTH_UNSUPPORTED'
  );
}

// 仅旧版桌面 AgentDock 缺少 /internal/runtime/diagnostics 路由时返回该错误码，用于区分“升级提示”与“节点不支持”。
export function isDiagnosticsVersionUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as RuntimeErrorLike;
  return candidate.code === 'AGENTDOCK_DIAGNOSTICS_UNSUPPORTED';
}
