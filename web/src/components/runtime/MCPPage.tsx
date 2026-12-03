import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  ArrowUpRight,
  Cable,
  KeyRound,
  Link,
  LogIn,
  Package,
  Power,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
import Dialog from '../Dialog';
import MobileDrilldownBar from '../MobileDrilldownBar';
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
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import RuntimeUnsupportedCard from './RuntimeUnsupportedCard';
import { isRuntimeUnsupportedError } from './runtimeNodeSupport';

type MCPServer = {
  name: string;
  description: string;
  transport: string;
  source_type?: string;
  plugin_name?: string;
  enabled: boolean;
  status: string;
  tool_count: number;
  last_error?: string;
  refreshed_at?: string;
};

type MCPConfig = {
  name: string;
  description: string;
  transport: string;
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  header_env?: Record<string, string>;
  env_from_env?: Record<string, string>;
};

type MCPListResponse = { ok: boolean; servers: MCPServer[]; count: number };
type MCPDetailResponse = { ok: boolean; server: MCPServer; config: MCPConfig };
type MCPEnvResponse = { ok: boolean; items: Array<{ key: string; configured: boolean }>; count: number };
type MCPAuthorizeResponse = { ok: boolean; authorization_url?: string; callback_id?: string; expires_at?: string };

type AddForm = {
  name: string;
  description: string;
  transport: 'streamable_http' | 'stdio';
  url: string;
  command: string;
  args: string;
  cwd: string;
  timeout: string;
  enabled: boolean;
};

const emptyAddForm: AddForm = {
  name: '', description: '', transport: 'streamable_http', url: '', command: '', args: '', cwd: '', timeout: '30000', enabled: true,
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return `${error.code || error.status}: ${error.message}`;
  return error instanceof Error ? error.message : fallback;
}

function isServerAbnormal(server: Pick<MCPServer, 'status' | 'last_error'>): boolean {
  if (server.status === 'auth_required' || server.status === 'authorizing') return false;
  return server.status === 'error' || server.status === 'failed' || Boolean(server.last_error);
}

function serverStatusLabel(server: MCPServer, t: TFunction): string {
  if (!server.enabled) return t('Not enabled');
  if (server.status === 'auth_required') return t('Authorization required');
  if (server.status === 'authorizing') return t('Authorizing…');
  return isServerAbnormal(server) ? t('Abnormal') : t('Normal');
}

function statusBadgeVariant(server: MCPServer): 'success' | 'warning' | 'destructive' | 'secondary' {
  if (!server.enabled) return 'secondary';
  if (server.status === 'auth_required' || server.status === 'authorizing') return 'warning';
  return isServerAbnormal(server) ? 'destructive' : 'success';
}

type MCPGroup = { key: string; pluginName?: string; items: MCPServer[] };

// Plugin 托管的 MCP 由 AgentDock 以 source_type=plugin 标记；按所属插件分组，独立 MCP 排在最前。
function groupServers(servers: MCPServer[]): MCPGroup[] {
  const standalone: MCPServer[] = [];
  const byPlugin = new Map<string, MCPServer[]>();
  for (const server of servers) {
    if (isPluginOwned(server)) {
      const name = server.plugin_name || '';
      const bucket = byPlugin.get(name);
      if (bucket) bucket.push(server);
      else byPlugin.set(name, [server]);
    } else {
      standalone.push(server);
    }
  }
  const groups: MCPGroup[] = standalone.length > 0 ? [{ key: 'standalone', items: standalone }] : [];
  for (const name of [...byPlugin.keys()].sort((a, b) => a.localeCompare(b))) {
    groups.push({ key: `plugin:${name}`, pluginName: name, items: byPlugin.get(name) ?? [] });
  }
  return groups;
}

function isPluginOwned(server: Pick<MCPServer, 'source_type'>): boolean {
  return server.source_type === 'plugin';
}

function mcpSelectionFromHash(): string {
  const [section, encodedName] = window.location.hash.replace(/^#\/?/, '').split('/');
  if (section !== 'mcp' || !encodedName) return '';
  try {
    return decodeURIComponent(encodedName);
  } catch {
    return '';
  }
}

function actionMessage(action: string, name: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  switch (action) {
    case 'refresh': return t('Refreshed tools for “{{name}}”.', { name });
    case 'enable': return t('Enabled “{{name}}”.', { name });
    case 'disable': return t('Disabled “{{name}}”.', { name });
    case 'remove': return t('Removed “{{name}}”.', { name });
    case 'env_set': return t('Saved environment variable for “{{name}}”.', { name });
    case 'env_unset': return t('Deleted environment variable for “{{name}}”.', { name });
    default: return t('Operation completed for “{{name}}”.', { name });
  }
}

export default function MCPPage({
  nodeID,
  refreshToken,
  addOpen,
  onAddOpenChange,
  isPhone = false,
  onUnsupportedChange,
}: {
  nodeID: string;
  refreshToken: number;
  addOpen: boolean;
  onAddOpenChange: (open: boolean) => void;
  isPhone?: boolean;
  onUnsupportedChange?: (unsupported: boolean) => void;
}) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<MCPServer[]>([]);
  const [selectedName, setSelectedName] = useState(mcpSelectionFromHash);
  const [detail, setDetail] = useState<MCPDetailResponse | null>(null);
  const [envItems, setEnvItems] = useState<MCPEnvResponse['items']>([]);
  const [loading, setLoading] = useState(!isPhone);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [unsupported, setUnsupported] = useState(isPhone);
  const [removeTarget, setRemoveTarget] = useState<MCPServer | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() => Boolean(mcpSelectionFromHash()));
  const [addForm, setAddForm] = useState<AddForm>(emptyAddForm);
  const [envKey, setEnvKey] = useState('');
  const [envValue, setEnvValue] = useState('');
  const detailRequestRef = useRef(0);
  const runtimeBase = `/v1/runtime/nodes/${encodeURIComponent(nodeID)}`;

  const selected = useMemo(
    () => servers.find((server) => server.name === selectedName) || servers[0] || null,
    [servers, selectedName],
  );

  async function loadServers(preferredName = selectedName) {
    if (isPhone) {
      setUnsupported(true);
      setLoading(false);
      setError('');
      onAddOpenChange(false);
      onUnsupportedChange?.(true);
      return;
    }
    setLoading(true);
    setError('');
    setUnsupported(false);
    try {
      const result = await api<MCPListResponse>(`${runtimeBase}/mcp`);
      onUnsupportedChange?.(false);
      setServers(result.servers || []);
      const nextName = result.servers?.some((server) => server.name === preferredName)
        ? preferredName
        : result.servers?.[0]?.name || '';
      setSelectedName(nextName);
      if (!nextName) {
        setDetail(null);
        setEnvItems([]);
      }
    } catch (loadError) {
      if (isRuntimeUnsupportedError(loadError)) {
        setUnsupported(true);
        setError('');
        onAddOpenChange(false);
        onUnsupportedChange?.(true);
        return;
      }
      setError(errorMessage(loadError, t('MCP operation failed')));
    } finally {
      setLoading(false);
    }
  }

  async function loadDetail(name: string) {
    if (!name || unsupported) return;
    const requestID = ++detailRequestRef.current;
    try {
      const [detailResult, envResult] = await Promise.all([
        api<MCPDetailResponse>(`${runtimeBase}/mcp/${encodeURIComponent(name)}`),
        api<MCPEnvResponse>(`${runtimeBase}/mcp/${encodeURIComponent(name)}/environment`),
      ]);
      if (requestID === detailRequestRef.current) {
        setDetail(detailResult);
        setEnvItems(envResult.items || []);
      }
    } catch (loadError) {
      if (requestID === detailRequestRef.current) {
        if (isRuntimeUnsupportedError(loadError)) {
          setUnsupported(true);
          setError('');
          onAddOpenChange(false);
          onUnsupportedChange?.(true);
          return;
        }
        setError(errorMessage(loadError, t('MCP operation failed')));
      }
    }
  }

  useEffect(() => {
    void loadServers();
  }, [isPhone, refreshToken, nodeID]);

  useEffect(() => {
    detailRequestRef.current += 1;
    setDetail(null);
    if (!unsupported && selected?.name) void loadDetail(selected.name);
  }, [selected?.name, nodeID, unsupported]);

  useEffect(() => {
    if (unsupported || !servers.some((server) => server.status === 'authorizing')) return;
    const timer = window.setInterval(() => {
      void loadServers(selectedName);
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [servers, selectedName, nodeID, unsupported]);

  async function manage(action: string, name: string, payload: Record<string, unknown> = {}): Promise<boolean> {
    setBusy(`${action}:${name}`);
    setError('');
    try {
      await api(`${runtimeBase}/mcp`, {
        method: 'POST',
        body: JSON.stringify({ action, name, ...payload }),
        timeoutMs: action === 'refresh' ? 60_000 : 15_000,
      });
      await loadServers(name);
      if (action !== 'remove') await loadDetail(name);
      toast.success(actionMessage(action, name, t));
      return true;
    } catch (actionError) {
      setError(errorMessage(actionError, t('MCP operation failed')));
      return false;
    } finally {
      setBusy('');
    }
  }

  async function authorize(name: string) {
    setBusy(`authorize:${name}`);
    setError('');
    const authWindow = window.open('', 'agentdock-mcp-oauth', 'popup,width=720,height=760');
    try {
      const result = await api<MCPAuthorizeResponse>(`${runtimeBase}/mcp/${encodeURIComponent(name)}/authorize`, { method: 'POST' });
      if (!result.authorization_url) throw new Error(t('AgentDock did not return an authorization URL.'));
      if (authWindow) {
        try { authWindow.opener = null; } catch { /* browser policy may already isolate it */ }
        authWindow.location.replace(result.authorization_url);
      } else {
        window.location.assign(result.authorization_url);
      }
      await loadServers(name);
      await loadDetail(name);
      toast.success(t('Authorization opened for “{{name}}”. Complete consent in the new window.', { name }));
    } catch (authError) {
      authWindow?.close();
      setError(errorMessage(authError, t('MCP authorization failed')));
    } finally {
      setBusy('');
    }
  }

  async function addServer(event: FormEvent) {
    event.preventDefault();
    const name = addForm.name.trim();
    if (!name) return;
    setBusy('add');
    setError('');
    try {
      const payload = {
        action: 'add',
        name,
        description: addForm.description.trim(),
        transport: addForm.transport,
        url: addForm.transport === 'streamable_http' ? addForm.url.trim() : undefined,
        command: addForm.transport === 'stdio' ? addForm.command.trim() : undefined,
        args: addForm.transport === 'stdio' ? splitArgs(addForm.args) : undefined,
        cwd: addForm.transport === 'stdio' ? addForm.cwd.trim() : undefined,
        timeout_ms: Number(addForm.timeout) || 30000,
        enabled: addForm.enabled,
      };
      await api(`${runtimeBase}/mcp`, { method: 'POST', body: JSON.stringify(payload) });
      onAddOpenChange(false);
      setAddForm(emptyAddForm);
      await loadServers(name);
      setMobileDetailOpen(true);
      toast.success(t('Added MCP “{{name}}”.', { name }));
    } catch (addError) {
      setError(errorMessage(addError, t('MCP operation failed')));
    } finally {
      setBusy('');
    }
  }

  async function saveEnvironment(event: FormEvent) {
    event.preventDefault();
    if (!selected || !envKey.trim()) return;
    if (await manage('env_set', selected.name, { key: envKey.trim(), value: envValue })) {
      setEnvKey('');
      setEnvValue('');
    }
  }

  async function removeEnvironment(key: string) {
    if (!selected) return;
    await manage('env_unset', selected.name, { key });
  }

  async function removeServer() {
    const target = removeTarget;
    if (!target) return;
    if (await manage('remove', target.name)) {
      setRemoveTarget(null);
      setMobileDetailOpen(false);
    }
  }

  if (isPhone || unsupported) {
    return <RuntimeUnsupportedCard capability="mcp" isPhone={isPhone} />;
  }

  return (
    <section className="space-y-4">
      {error && <Alert tone="danger">{error}</Alert>}

      <section className="grid items-start gap-4 md:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)]">
        <Card
          className={cn(
            'min-w-0 gap-0 overflow-hidden py-0',
            mobileDetailOpen ? 'hidden md:flex' : 'flex',
          )}
        >
          <div className="flex items-baseline gap-2 border-b border-border/70 px-3.5 py-3">
            <strong className="text-base font-semibold text-foreground">{servers.length}</strong>
            <span className="text-xs text-muted-foreground">{t('registered services')}</span>
          </div>

          <div className="md:max-h-[calc(100vh-250px)] md:overflow-y-auto">
            {loading && servers.length === 0 ? (
              <div className="space-y-2 p-3">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : !loading && servers.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  icon={Cable}
                  title={t('No MCP registered yet')}
                  description={t('HTTP or stdio MCP services will appear here once added.')}
                  className="py-8"
                />
              </div>
            ) : (
              groupServers(servers).map((group) => (
                <section key={group.key} className="border-b border-border/70 last:border-b-0">
                  <header className="flex items-center gap-1.5 bg-muted/35 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
                    <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-semibold text-foreground/80">
                      {group.key === 'standalone' ? (
                        <Cable className="size-3.5 shrink-0" />
                      ) : (
                        <Package className="size-3.5 shrink-0" />
                      )}
                      <span className="truncate">
                        {group.key === 'standalone' ? t('Standalone MCP') : group.pluginName || t('Plugin')}
                      </span>
                    </span>
                    <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                      {group.items.length}
                    </Badge>
                    {group.pluginName && (
                      <a
                        href={`#plugins/${encodeURIComponent(group.pluginName)}`}
                        className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-primary hover:underline"
                      >
                        {t('View Plugin')}
                        <ArrowUpRight className="size-3" />
                      </a>
                    )}
                  </header>
                  <div className="divide-y divide-border/50">
                    {group.items.map((server) => {
                      const isActive = selected?.name === server.name;
                      return (
                        <button
                          key={server.name}
                          type="button"
                          onClick={() => {
                            setSelectedName(server.name);
                            setMobileDetailOpen(true);
                          }}
                          className={cn(
                            'flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                            isActive
                              ? 'bg-primary/[0.07] dark:bg-primary/15'
                              : 'hover:bg-muted/40',
                          )}
                        >
                          <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                            {server.transport === 'stdio' ? (
                              <Terminal className="size-4" />
                            ) : (
                              <Link className="size-4" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1">
                            <strong className="block truncate text-sm font-medium text-foreground">
                              {server.name}
                            </strong>
                            <small className="block truncate text-xs text-muted-foreground">
                              {server.description || server.transport}
                            </small>
                          </span>
                          <Badge variant={statusBadgeVariant(server)} className="shrink-0">
                            {serverStatusLabel(server, t)}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </Card>

        <section className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
          {selected && (
            <MobileDrilldownBar
              label={t('MCP details')}
              title={selected.name}
              meta={selected.transport}
              onBack={() => setMobileDetailOpen(false)}
            />
          )}
          {selected && detail ? (
            <MCPDetail
              server={detail.server}
              config={detail.config}
              envItems={envItems}
              envKey={envKey}
              envValue={envValue}
              busy={busy}
              onEnvKey={setEnvKey}
              onEnvValue={setEnvValue}
              onSaveEnvironment={saveEnvironment}
              onRemoveEnvironment={removeEnvironment}
              onRefresh={() => void manage('refresh', selected.name)}
              onAuthorize={() => void authorize(selected.name)}
              onToggle={() => void manage(selected.enabled ? 'disable' : 'enable', selected.name)}
              onRemove={() => setRemoveTarget(selected)}
            />
          ) : selected ? (
            <Card className="py-5">
              <CardContent className="space-y-3 px-5">
                <Skeleton className="h-6 w-48" />
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-24 w-full rounded-lg" />
              </CardContent>
            </Card>
          ) : (
            <Card className="py-2">
              <CardContent className="p-4">
                <EmptyState
                  icon={Server}
                  title={t('Select an MCP service')}
                  description={t('Select a registered MCP on the left to inspect its status, refresh tools, or configure isolated environment variables.')}
                />
              </CardContent>
            </Card>
          )}
        </section>
      </section>

      {addOpen && (
        <Dialog
          title={t('Add MCP service')}
          description={t('Configuration is written to AgentDock; save sensitive values to the isolated environment after adding.')}
          onClose={() => onAddOpenChange(false)}
          wide
        >
          <form className="grid gap-4 sm:grid-cols-2" onSubmit={addServer}>
            <div className="space-y-2">
              <Label htmlFor="mcp-add-name">{t('Name')}</Label>
              <Input
                id="mcp-add-name"
                required
                value={addForm.name}
                onChange={(event) => setAddForm({ ...addForm, name: event.target.value })}
                placeholder={t('e.g. github')}
                data-dialog-initial-focus
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="mcp-add-description">{t('Description')}</Label>
              <Input
                id="mcp-add-description"
                value={addForm.description}
                onChange={(event) => setAddForm({ ...addForm, description: event.target.value })}
                placeholder={t('What capabilities this MCP provides')}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="mcp-add-transport">{t('Transport')}</Label>
              <Select
                value={addForm.transport}
                onValueChange={(value) => setAddForm({ ...addForm, transport: value as AddForm['transport'] })}
              >
                <SelectTrigger id="mcp-add-transport">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="streamable_http">Streamable HTTP</SelectItem>
                  <SelectItem value="stdio">stdio</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="mcp-add-timeout">{t('Timeout (ms)')}</Label>
              <Input
                id="mcp-add-timeout"
                inputMode="numeric"
                value={addForm.timeout}
                onChange={(event) => setAddForm({ ...addForm, timeout: event.target.value })}
              />
            </div>

            {addForm.transport === 'streamable_http' ? (
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="mcp-add-url">{t('Service URL')}</Label>
                <Input
                  id="mcp-add-url"
                  required
                  type="url"
                  value={addForm.url}
                  onChange={(event) => setAddForm({ ...addForm, url: event.target.value })}
                  placeholder="https://example.com/mcp"
                  className="font-mono text-xs"
                />
              </div>
            ) : (
              <>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="mcp-add-command">{t('Command')}</Label>
                  <Input
                    id="mcp-add-command"
                    required
                    value={addForm.command}
                    onChange={(event) => setAddForm({ ...addForm, command: event.target.value })}
                    placeholder="npx"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="mcp-add-args">{t('Arguments')}</Label>
                  <Input
                    id="mcp-add-args"
                    value={addForm.args}
                    onChange={(event) => setAddForm({ ...addForm, args: event.target.value })}
                    placeholder="-y @modelcontextprotocol/server"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="mcp-add-cwd">{t('Working directory')}</Label>
                  <Input
                    id="mcp-add-cwd"
                    value={addForm.cwd}
                    onChange={(event) => setAddForm({ ...addForm, cwd: event.target.value })}
                    placeholder={t('Optional')}
                    className="font-mono text-xs"
                  />
                </div>
              </>
            )}

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-3 sm:col-span-2">
              <Label htmlFor="mcp-add-enabled" className="text-sm font-medium">
                {t('Enable immediately after adding')}
              </Label>
              <Switch
                id="mcp-add-enabled"
                checked={addForm.enabled}
                onCheckedChange={(checked) => setAddForm({ ...addForm, enabled: checked })}
              />
            </div>

            <footer className="flex justify-end gap-2 pt-2 sm:col-span-2">
              <Button type="button" variant="outline" onClick={() => onAddOpenChange(false)}>
                {t('Cancel')}
              </Button>
              <Button type="submit" disabled={busy === 'add'}>
                {busy === 'add' ? t('Adding…') : t('Add MCP')}
              </Button>
            </footer>
          </form>
        </Dialog>
      )}

      <AlertDialog open={Boolean(removeTarget)} onOpenChange={(open) => !open && !busy && setRemoveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Remove MCP service')}</AlertDialogTitle>
            <AlertDialogDescription>
              {removeTarget && t('Will remove “{{name}}” from the AgentDock registry; isolated environment files will not be deleted automatically.', { name: removeTarget.name })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(busy)}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={Boolean(busy)}
              onClick={(event) => {
                event.preventDefault();
                void removeServer();
              }}
            >
              {t('Confirm removal')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function MCPDetail({
  server,
  config,
  envItems,
  envKey,
  envValue,
  busy,
  onEnvKey,
  onEnvValue,
  onSaveEnvironment,
  onRemoveEnvironment,
  onRefresh,
  onAuthorize,
  onToggle,
  onRemove,
}: {
  server: MCPServer;
  config: MCPConfig;
  envItems: MCPEnvResponse['items'];
  envKey: string;
  envValue: string;
  busy: string;
  onEnvKey: (value: string) => void;
  onEnvValue: (value: string) => void;
  onSaveEnvironment: (event: FormEvent) => void;
  onRemoveEnvironment: (key: string) => void;
  onRefresh: () => void;
  onAuthorize: () => void;
  onToggle: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const pluginOwned = isPluginOwned(server);

  return (
    <Card className="gap-5 py-5">
      <CardHeader className="border-b border-border/70 px-5 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {server.transport}
            </span>
            <CardTitle className="mt-1 text-lg font-semibold">{server.name}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {server.description || t('No description.')}
            </p>
          </div>
          <Badge variant={statusBadgeVariant(server)} className="shrink-0">
            {serverStatusLabel(server, t)}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 px-5">
        <div className="flex flex-wrap items-center gap-2">
          {server.transport === 'streamable_http' && (server.status === 'auth_required' || server.status === 'authorizing') && (
            <Button
              type="button"
              size="sm"
              disabled={Boolean(busy) || !server.enabled}
              onClick={onAuthorize}
            >
              <LogIn className="size-3.5" />
              {server.status === 'authorizing' ? t('Open authorization') : t('Authorize')}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={Boolean(busy) || !server.enabled || server.status === 'auth_required' || server.status === 'authorizing'}
            title={server.enabled ? t('Rediscover MCP tools') : t('Please enable the MCP service first')}
            onClick={onRefresh}
          >
            <RefreshCw className={cn('size-3.5', busy.startsWith('refresh:') && 'animate-spin')} />
            {t('Refresh tools')}
          </Button>
          {!pluginOwned && (
            <Button type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={onToggle}>
              <Power className="size-3.5" />
              {server.enabled ? t('Disable') : t('Enable')}
            </Button>
          )}
          {!pluginOwned && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(busy)}
              onClick={onRemove}
              className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-3.5" />
              {t('Remove')}
            </Button>
          )}
        </div>

        {pluginOwned && (
          <Alert
            tone="info"
            title={t('Managed by plugin {{name}}', { name: server.plugin_name || t('Plugin') })}
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-xs leading-5">
                {t('Enable, disable and removal follow the parent plugin lifecycle. You can still refresh tools, authorize and configure isolated environment variables here.')}
              </span>
              {server.plugin_name && (
                <Button asChild variant="outline" size="sm" className="shrink-0 self-start sm:self-auto">
                  <a href={`#plugins/${encodeURIComponent(server.plugin_name)}`}>
                    {t('View Plugin')}
                    <ArrowUpRight className="size-3.5" />
                  </a>
                </Button>
              )}
            </div>
          </Alert>
        )}

        <section className="grid grid-cols-3 gap-3">
          <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
            <span className="block text-[11px] font-medium text-muted-foreground">{t('Tools')}</span>
            <strong className="mt-1 block text-base font-semibold text-foreground">{server.tool_count || 0}</strong>
          </div>
          <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
            <span className="block text-[11px] font-medium text-muted-foreground">{t('Transport')}</span>
            <strong className="mt-1 block truncate font-mono text-sm font-semibold text-foreground">
              {server.transport}
            </strong>
          </div>
          <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
            <span className="block text-[11px] font-medium text-muted-foreground">{t('Status')}</span>
            <strong className="mt-1 block truncate text-sm font-semibold text-foreground">
              {serverStatusLabel(server, t)}
            </strong>
          </div>
        </section>

        {server.last_error && (
          <Alert tone={server.status === 'auth_required' || server.status === 'authorizing' ? 'warning' : 'danger'}>
            {server.last_error}
          </Alert>
        )}

        <section className="space-y-2">
          <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t('Connection configuration')}
          </h4>
          <dl className="space-y-2 rounded-lg border border-border bg-muted/20 p-3.5 text-xs">
            <div className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">
                {config.transport === 'stdio' ? t('Command') : 'URL'}
              </dt>
              <dd className="mt-0.5 break-all font-mono text-foreground">
                {config.transport === 'stdio'
                  ? [config.command, ...(config.args || [])].filter(Boolean).join(' ')
                  : config.url || t('None')}
              </dd>
            </div>
            {config.cwd && (
              <div className="min-w-0 border-t border-border/60 pt-2">
                <dt className="text-[11px] font-medium text-muted-foreground">{t('Working directory')}</dt>
                <dd className="mt-0.5 break-all font-mono text-foreground">{config.cwd}</dd>
              </div>
            )}
          </dl>
        </section>

        <section className="space-y-3 rounded-xl border border-border bg-muted/15 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-foreground">{t('Isolated Environment')}</h4>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t('Only shows variable names and configuration status; original values are never read.')}
              </p>
            </div>
            <KeyRound className="size-4 shrink-0 text-muted-foreground" />
          </div>

          <div className="space-y-1.5">
            {envItems.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border bg-card/60 px-3 py-4 text-center text-xs text-muted-foreground">
                {t('No environment variables configured.')}
              </p>
            ) : (
              envItems.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <strong className="truncate font-mono text-xs font-semibold text-foreground">
                      {item.key}
                    </strong>
                    <Badge variant={item.configured ? 'success' : 'secondary'}>
                      {item.configured ? t('Configured') : t('Empty')}
                    </Badge>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={Boolean(busy)}
                    onClick={() => onRemoveEnvironment(item.key)}
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    {t('Delete')}
                  </Button>
                </div>
              ))
            )}
          </div>

          <form className="grid items-end gap-2.5 pt-1 sm:grid-cols-[1fr_1fr_auto]" onSubmit={onSaveEnvironment}>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-env-key" className="text-xs">{t('Variable name')}</Label>
              <Input
                id="mcp-env-key"
                required
                value={envKey}
                onChange={(event) => onEnvKey(event.target.value)}
                placeholder="API_TOKEN"
                autoComplete="off"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="mcp-env-value" className="text-xs">{t('Variable value')}</Label>
              <Input
                id="mcp-env-value"
                required
                type="password"
                value={envValue}
                onChange={(event) => onEnvValue(event.target.value)}
                placeholder={t('Will not be shown again after saving')}
                autoComplete="new-password"
              />
            </div>
            <Button type="submit" size="sm" disabled={Boolean(busy)} className="h-9">
              <KeyRound className="size-3.5" />
              {t('Save variable')}
            </Button>
          </form>
        </section>
      </CardContent>
    </Card>
  );
}

function splitArgs(value: string): string[] {
  return value.match(/(?:[^\s"]+|"[^"]*")+/g)?.map((item) => item.replace(/^"|"$/g, '')) || [];
}
