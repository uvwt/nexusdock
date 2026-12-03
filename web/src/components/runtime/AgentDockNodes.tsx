import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, CirclePlus, Copy, Pencil, RefreshCw, Server, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
import type {
  AgentDockNode,
  AgentDockNodeListResponse,
  AgentDockNodeResponse,
  AgentDockNodeUpdateRequest,
  AgentDockPairingCodeResponse,
  RuntimeNodeHealthResponse,
} from '../../api/generated';
import Dialog from '../Dialog';
import { Alert } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { supportsDesktopRuntime } from './runtimeNodeSupport';

const selectedNodeStorageKey = 'nexus:runtime-node-id';
const nodeHealthCacheTTLMs = 10_000;

type NodeHealthStatus = 'loading' | 'ready' | 'unsupported' | 'unavailable';

type NodeHealthEntry = {
  status: NodeHealthStatus;
  data?: RuntimeNodeHealthResponse;
  fetchedAt: number;
  refreshing?: boolean;
};

// 模块级 10 秒前端内存缓存：切换设置子页或短时间重渲染节点页时直接复用，不重复触发远端采样。
const nodeHealthCache = new Map<string, NodeHealthEntry>();

function isUnsupportedHealthError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return (
    error.status === 501
    || error.code === 'AGENTDOCK_HEALTH_UNSUPPORTED'
    || error.upstreamCode === 'HEALTH_UNSUPPORTED'
  );
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const digits = index >= 3 ? 1 : value >= 100 || index === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[index]}`;
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  return `${Math.round(value)}%`;
}

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${Math.max(1, minutes)}m`;
}

function usageToneClass(percent: number): string {
  if (!Number.isFinite(percent)) return 'text-foreground';
  if (percent >= 90) return 'text-red-600 dark:text-red-400';
  if (percent >= 80) return 'text-amber-600 dark:text-amber-400';
  return 'text-foreground';
}

function barToneClass(percent: number): string {
  if (!Number.isFinite(percent)) return 'bg-muted-foreground/40';
  if (percent >= 90) return 'bg-red-500 dark:bg-red-400';
  if (percent >= 80) return 'bg-amber-500 dark:bg-amber-400';
  return 'bg-emerald-500/80 dark:bg-emerald-400/80';
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function NodeHealthStrip({
  health,
  onRefresh,
}: {
  health?: NodeHealthEntry;
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  if (!health || health.status === 'loading') {
    return (
      <div
        data-testid="node-health-loading"
        className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5"
      >
        <Skeleton className="h-4 w-16 rounded" />
        <Skeleton className="h-4 w-28 rounded" />
        <Skeleton className="h-4 w-28 rounded" />
        <Skeleton className="h-4 w-20 rounded" />
      </div>
    );
  }

  if (health.status === 'unsupported') {
    return (
      <div
        data-testid="node-health-unsupported"
        className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground"
      >
        <span>{t('Health snapshot requires a newer AgentDock version')}</span>
      </div>
    );
  }

  if (health.status === 'unavailable' || !health.data) {
    return (
      <div
        data-testid="node-health-unavailable"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs text-muted-foreground"
      >
        <span>{t('Health snapshot unavailable')}</span>
        <button
          type="button"
          onClick={onRefresh}
          disabled={Boolean(health.refreshing)}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw className={cn('size-3', health.refreshing && 'animate-spin')} />
          {t('Retry')}
        </button>
      </div>
    );
  }

  const snap = health.data;
  const metrics = [
    {
      key: 'cpu',
      label: t('CPU'),
      value: formatPercent(snap.cpu_percent),
      detail: snap.load ? `${t('Load')} ${snap.load.load1.toFixed(2)}` : undefined,
      percent: snap.cpu_percent,
    },
    {
      key: 'memory',
      label: t('Memory'),
      value: formatPercent(snap.memory.used_percent),
      detail: `${formatBytes(snap.memory.used_bytes)} / ${formatBytes(snap.memory.total_bytes)}`,
      percent: snap.memory.used_percent,
    },
    {
      key: 'disk',
      label: snap.disk.path ? `${t('Disk')} (${snap.disk.path})` : t('Disk'),
      value: formatPercent(snap.disk.used_percent),
      detail: `${formatBytes(snap.disk.used_bytes)} / ${formatBytes(snap.disk.total_bytes)}`,
      percent: snap.disk.used_percent,
    },
  ];

  return (
    <div
      data-testid="node-health-strip"
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/60 pt-2.5 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        {metrics.map((metric) => (
          <div key={metric.key} className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{metric.label}</span>
            <span className={cn('font-mono font-medium tabular-nums', usageToneClass(metric.percent))}>
              {metric.value}
            </span>
            <span
              aria-hidden="true"
              className="hidden h-1.5 w-11 overflow-hidden rounded-full bg-foreground/10 sm:inline-block"
            >
              <span
                className={cn('block h-full rounded-full transition-all', barToneClass(metric.percent))}
                style={{ width: `${clampPercent(metric.percent)}%` }}
              />
            </span>
            {metric.detail && (
              <span className="hidden font-mono text-[11px] text-muted-foreground tabular-nums xl:inline">
                {metric.detail}
              </span>
            )}
          </div>
        ))}

        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">{t('Uptime')}</span>
          <span className="font-mono font-medium text-foreground tabular-nums">
            {formatUptime(snap.uptime_seconds)}
          </span>
        </div>
      </div>

      <button
        type="button"
        onClick={onRefresh}
        disabled={Boolean(health.refreshing)}
        title={t('Refresh health snapshot')}
        aria-label={t('Refresh health snapshot')}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        <RefreshCw className={cn('size-3', health.refreshing && 'animate-spin')} />
        <span>{health.refreshing ? t('Refreshing…') : t('Refresh health')}</span>
      </button>
    </div>
  );
}

export function useAgentDockNodes(refreshToken: number) {
  const { t } = useTranslation();
  const [nodes, setNodes] = useState<AgentDockNode[]>([]);
  const [selectedNodeID, setSelectedNodeID] = useState(() => window.localStorage.getItem(selectedNodeStorageKey) || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);
  const selectNode = useCallback((nodeID: string) => {
    setSelectedNodeID(nodeID);
    if (nodeID) window.localStorage.setItem(selectedNodeStorageKey, nodeID);
    else window.localStorage.removeItem(selectedNodeStorageKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    api<AgentDockNodeListResponse>('/v1/runtime/nodes').then((result) => {
      if (cancelled) return;
      const next = result.nodes || [];
      setNodes(next);
      if (selectedNodeID && !next.some((node) => node.id === selectedNodeID && node.enabled)) selectNode('');
    }).catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : t('Failed to load AgentDock nodes'));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [refreshToken, revision, selectedNodeID, selectNode, t]);

  const selectedNode = useMemo(
    () => nodes.find((node) => node.id === selectedNodeID && node.enabled) || null,
    [nodes, selectedNodeID],
  );
  return { nodes, selectedNode, selectedNodeID, loading, error, reload, selectNode };
}

export function AgentDockNodeSelector({ nodes, selectedNodeID, onSelect }: {
  nodes: AgentDockNode[];
  selectedNodeID: string;
  onSelect: (nodeID: string) => void;
}) {
  const { t } = useTranslation();
  const enabledNodes = nodes.filter((node) => node.enabled);
  const selectValue = enabledNodes.some((node) => node.id === selectedNodeID) ? selectedNodeID : '';

  return (
    <div className="flex w-full items-center gap-2 sm:w-auto">
      <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Server className="size-4" />
        <span>AgentDock</span>
      </span>
      <Select value={selectValue || undefined} onValueChange={(value) => onSelect(value)}>
        <SelectTrigger
          aria-label={t('Select AgentDock node')}
          className="h-9 min-w-[200px] flex-1 bg-card sm:w-[240px] sm:flex-initial"
        >
          <SelectValue placeholder={t('Please select a node')} />
        </SelectTrigger>
        <SelectContent>
          {enabledNodes.map((node) => (
            <SelectItem key={node.id} value={node.id}>
              {node.name}{node.online ? '' : t(' (offline)')}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function AgentDockNodeRequired({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Card className="py-2">
      <CardContent className="p-4">
        <EmptyState
          icon={Server}
          title={t('Please select an AgentDock node')}
          description={t('Node operations must explicitly specify a device. Please select from above, or pair an AgentDock first.')}
          action={children}
        />
      </CardContent>
    </Card>
  );
}

export function AgentDockNodesPanel({
  nodes,
  selectedNodeID,
  loading,
  error,
  onReload,
  onSelect,
}: {
  nodes: AgentDockNode[];
  selectedNodeID: string;
  loading: boolean;
  error: string;
  onReload: () => void;
  onSelect: (nodeID: string) => void;
}) {
  const { t } = useTranslation();
  const [pairing, setPairing] = useState<AgentDockPairingCodeResponse['pairing'] | null>(null);
  const [editing, setEditing] = useState<AgentDockNode | null>(null);
  const [deleting, setDeleting] = useState<AgentDockNode | null>(null);
  const [editName, setEditName] = useState('');
  const [editEnabled, setEditEnabled] = useState(true);
  const [busy, setBusy] = useState('');
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [actionError, setActionError] = useState('');
  const [healthByNode, setHealthByNode] = useState<Record<string, NodeHealthEntry>>({});
  const healthRequestSeq = useRef<Record<string, number>>({});

  // 手机端等不支持桌面 Runtime API 的节点不具备宿主机健康快照，跳过采样避免误报“需更新 AgentDock”。
  const onlineNodeIDs = useMemo(
    () => nodes
      .filter((node) => node.enabled && node.online && supportsDesktopRuntime(node))
      .map((node) => node.id)
      .sort(),
    [nodes],
  );
  const onlineNodeKey = onlineNodeIDs.join('|');

  const fetchNodeHealth = useCallback((nodeID: string, force: boolean) => {
    const now = Date.now();
    const cached = nodeHealthCache.get(nodeID);
    if (!force && cached && cached.status !== 'loading' && now - cached.fetchedAt < nodeHealthCacheTTLMs) {
      setHealthByNode((current) => ({ ...current, [nodeID]: cached }));
      return;
    }

    const seq = (healthRequestSeq.current[nodeID] || 0) + 1;
    healthRequestSeq.current[nodeID] = seq;

    setHealthByNode((current) => {
      const previous = current[nodeID] || cached;
      if (previous && previous.status === 'ready' && previous.data) {
        return { ...current, [nodeID]: { ...previous, refreshing: true } };
      }
      if (previous && previous.status === 'unavailable') {
        return { ...current, [nodeID]: { ...previous, refreshing: true } };
      }
      return { ...current, [nodeID]: { status: 'loading', fetchedAt: now, refreshing: true } };
    });

    const query = force ? '?force=true' : '';
    void api<RuntimeNodeHealthResponse>(
      `/v1/runtime/nodes/${encodeURIComponent(nodeID)}/health${query}`,
      { timeoutMs: 4000 },
    ).then((data) => {
      if (healthRequestSeq.current[nodeID] !== seq) return;
      const entry: NodeHealthEntry = { status: 'ready', data, fetchedAt: Date.now(), refreshing: false };
      nodeHealthCache.set(nodeID, entry);
      setHealthByNode((current) => ({ ...current, [nodeID]: entry }));
    }).catch((cause) => {
      if (healthRequestSeq.current[nodeID] !== seq) return;
      const entry: NodeHealthEntry = {
        status: isUnsupportedHealthError(cause) ? 'unsupported' : 'unavailable',
        fetchedAt: Date.now(),
        refreshing: false,
      };
      nodeHealthCache.set(nodeID, entry);
      setHealthByNode((current) => ({ ...current, [nodeID]: entry }));
    });
  }, []);

  useEffect(() => {
    const ids = onlineNodeKey ? onlineNodeKey.split('|') : [];
    for (const nodeID of ids) {
      fetchNodeHealth(nodeID, false);
    }
  }, [onlineNodeKey, fetchNodeHealth]);

  async function createPairingCode() {
    if (busy) return;
    setBusy('pair');
    setActionError('');
    try {
      const result = await api<AgentDockPairingCodeResponse>('/v1/runtime/nodes/pairing-codes', { method: 'POST' });
      setPairing(result.pairing);
      setCopiedCode(false);
      setCopiedCommand(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('Failed to generate pairing code'));
    } finally {
      setBusy('');
    }
  }

  function openEdit(node: AgentDockNode) {
    setEditing(node);
    setEditName(node.name);
    setEditEnabled(node.enabled);
  }

  async function submitEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    setBusy('save');
    setActionError('');
    try {
      const payload: AgentDockNodeUpdateRequest = { name: editName.trim(), enabled: editEnabled };
      const result = await api<AgentDockNodeResponse>(`/v1/runtime/nodes/${encodeURIComponent(editing.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditing(null);
      onReload();
      toast.success(t('Updated {{name}}', { name: result.node.name }));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('Failed to save node'));
    } finally {
      setBusy('');
    }
  }

  async function remove() {
    if (!deleting || busy) return;
    setBusy('delete');
    setActionError('');
    try {
      await api(`/v1/runtime/nodes/${encodeURIComponent(deleting.id)}`, { method: 'DELETE' });
      if (selectedNodeID === deleting.id) onSelect('');
      const deletedName = deleting.name;
      setDeleting(null);
      onReload();
      toast.success(t('Deleted {{name}}', { name: deletedName }));
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : t('Failed to delete node'));
    } finally {
      setBusy('');
    }
  }

  async function copyPairingCode() {
    if (!pairing?.code) return;
    try {
      await navigator.clipboard.writeText(pairing.code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1600);
      toast.success(t('Pairing code copied'));
    } catch {
      // Clipboard fallback ignored when blocked by browser policy
    }
  }

  async function copyPairingCommand() {
    if (!pairCommand) return;
    try {
      await navigator.clipboard.writeText(pairCommand);
      setCopiedCommand(true);
      window.setTimeout(() => setCopiedCommand(false), 1600);
      toast.success(t('Command copied'));
    } catch {
      // Clipboard fallback ignored when blocked by browser policy
    }
  }

  const pairCommand = pairing
    ? `agentdock nexus pair --endpoint ${window.location.origin} --code ${pairing.code}`
    : '';

  const orderedNodes = [
    ...nodes.filter((node) => node.enabled),
    ...nodes.filter((node) => !node.enabled),
  ];
  const onlineCount = nodes.filter((node) => node.enabled && node.online).length;

  return (
    <Card className="gap-4 py-5">
      <CardHeader className="px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
              <Server className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base">{t('AgentDock nodes')}</CardTitle>
              <CardDescription className="mt-1">
                {loading
                  ? t('Loading node status…')
                  : t('{{count}} nodes · {{online}} online', { count: nodes.length, online: onlineCount })}
              </CardDescription>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => void createPairingCode()}
            disabled={busy === 'pair'}
            className="shrink-0 self-start sm:self-auto"
          >
            <CirclePlus className="size-4" />
            {busy === 'pair' ? t('Generating…') : t('Pair device')}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-5">
        {(error || actionError) && <Alert tone="danger">{error || actionError}</Alert>}

        {loading && nodes.length === 0 ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        ) : nodes.length === 0 ? (
          <EmptyState
            icon={Server}
            title={t('No AgentDock nodes have been paired.')}
            action={(
              <Button type="button" size="sm" onClick={() => void createPairingCode()} disabled={busy === 'pair'}>
                <CirclePlus className="size-4" />
                {busy === 'pair' ? t('Generating…') : t('Pair device')}
              </Button>
            )}
          />
        ) : (
          <div className="space-y-2.5">
            {orderedNodes.map((node) => {
              const isSelected = selectedNodeID === node.id;
              return (
                <article
                  key={node.id}
                  className={cn(
                    'flex flex-col gap-3 rounded-xl border p-4 transition-colors',
                    isSelected
                      ? 'border-primary/40 bg-primary/[0.03] dark:bg-primary/[0.06]'
                      : 'border-border bg-card/60 hover:bg-muted/20',
                  )}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                        <Server className="size-4" />
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="truncate text-sm font-semibold text-foreground">{node.name}</strong>
                          <code className="max-w-full truncate rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                            {node.id}
                          </code>
                          {!node.enabled ? (
                            <Badge variant="secondary">{t('Node disabled')}</Badge>
                          ) : (
                            <Badge variant={node.online ? 'success' : supportsDesktopRuntime(node) ? 'destructive' : 'secondary'}>
                              {node.online ? t('Online') : t('Offline')}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {node.os && node.arch ? `${node.os}/${node.arch}` : t('Waiting for first connection')}
                          {node.version ? ` · AgentDock ${node.version}` : ''}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {t('{{count}} node tools', { count: node.capabilities?.length || 0 })}
                          {/* 在线节点不重复展示连接时间，仅在离线时保留上次连接时间辅助排查。 */}
                          {!node.online && node.last_seen_at
                            ? ` · ${t('Recent {{time}}', { time: new Date(node.last_seen_at).toLocaleString() })}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 pl-12 sm:pl-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={Boolean(busy)}
                        onClick={() => openEdit(node)}
                      >
                        <Pencil className="size-3.5" />
                        {t('Edit')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={Boolean(busy)}
                        onClick={() => setDeleting(node)}
                        className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                      >
                        <Trash2 className="size-3.5" />
                        {t('Delete')}
                      </Button>
                    </div>
                  </div>

                  {node.enabled && node.online && supportsDesktopRuntime(node) && (
                    <NodeHealthStrip
                      health={healthByNode[node.id]}
                      onRefresh={() => fetchNodeHealth(node.id, true)}
                    />
                  )}
                </article>
              );
            })}
          </div>
        )}
      </CardContent>

      {pairing && (
        <Dialog
          title={t('Pair AgentDock')}
          description={t('Pairing code expires at {{time}} and can only be used once.', { time: new Date(pairing.expires_at).toLocaleString() })}
          onClose={() => setPairing(null)}
          wide
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-border bg-muted/40 p-4">
              <div className="mb-2 text-xs font-medium text-muted-foreground">
                {t('Pairing code')}
              </div>
              <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <div
                  data-testid="pairing-code-value"
                  className="min-w-0 flex-1 select-all rounded-lg border border-border bg-background px-4 py-3 text-center font-mono text-3xl font-semibold tracking-[0.28em] text-foreground tabular-nums sm:text-left"
                >
                  {pairing.code}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full shrink-0 sm:w-auto"
                  onClick={() => void copyPairingCode()}
                >
                  {copiedCode ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
                  {copiedCode ? t('Copied') : t('Copy pairing code')}
                </Button>
              </div>
              <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
                {t('Windows and Mac users can fill this in directly in the AgentDock control panel.')}
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-sm leading-6 text-foreground">
                {t('Run the following command on the target device, then restart AgentDock:')}
              </p>
              <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/60 px-3.5 py-3 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  <span aria-hidden="true" className="select-none font-mono text-xs text-muted-foreground">$</span>
                  <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-foreground">
                    {pairCommand}
                  </code>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full shrink-0 sm:w-auto"
                  aria-label={t('Copy command')}
                  title={t('Copy command')}
                  onClick={() => void copyPairingCommand()}
                >
                  {copiedCommand ? <Check className="size-4 text-emerald-600" /> : <Copy className="size-4" />}
                  {copiedCommand ? t('Copied') : t('Copy command')}
                </Button>
              </div>
            </div>
          </div>
        </Dialog>
      )}

      {editing && (
        <Dialog
          title={t('Edit {{name}}', { name: editing.name })}
          description={t('Device identity and connection credentials are managed by the pairing process.')}
          onClose={() => setEditing(null)}
        >
          <form className="space-y-4" onSubmit={submitEdit}>
            <div className="space-y-2">
              <Label htmlFor="edit-node-name">{t('Display name')}</Label>
              <Input
                id="edit-node-name"
                required
                maxLength={100}
                value={editName}
                onChange={(event) => setEditName(event.target.value)}
                data-dialog-initial-focus
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-3">
              <Label htmlFor="edit-node-enabled" className="text-sm font-medium">
                {t('Enable node')}
              </Label>
              <Switch
                id="edit-node-enabled"
                checked={editEnabled}
                onCheckedChange={setEditEnabled}
              />
            </div>

            <footer className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                {t('Cancel')}
              </Button>
              <Button type="submit" disabled={busy === 'save'}>
                {busy === 'save' ? t('Saving…') : t('Save')}
              </Button>
            </footer>
          </form>
        </Dialog>
      )}

      <AlertDialog open={Boolean(deleting)} onOpenChange={(open) => !open && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete AgentDock node')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('The Device Token for this device will be revoked immediately; local AgentDock service is unaffected.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {deleting && (
            <div className="space-y-2">
              <p className="text-sm text-foreground">
                {t('Are you sure you want to delete “{{name}}”?', { name: deleting.name })}
              </p>
              <code className="block truncate rounded-md border border-border bg-muted px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                {deleting.id}
              </code>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'delete'}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={busy === 'delete'}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
            >
              {busy === 'delete' ? t('Deleting…') : t('Confirm delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
