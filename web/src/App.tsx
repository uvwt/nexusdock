import { formatTime } from './lib/time';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import i18n from './i18n';
import {
  Activity, BrainCircuit, Cable, ChevronRight,
  CircleAlert, CirclePlus, Database, FileJson, Home, ListChecks, Menu, RefreshCw,
  Package, ServerCog, Settings, UserRound, Wrench, X,
} from 'lucide-react';
import RecallWorkspace from './RecallWorkspace';
import type { SystemStatus, WebSession, WebSessionResponse } from './api/generated';
import AccountSecurity from './AccountSecurity';
import AISettingsPanel from './components/settings/AISettingsPanel';
import LanguageSettingsPanel from './components/settings/LanguageSettingsPanel';
import MCPAccessPanel from './components/settings/MCPAccessPanel';
import { ApiError, api, setCSRFToken } from './api/client';
import WorkflowTemplatesPage from './components/workflows/WorkflowTemplatesPage';
import { SkillsPage, TaskCenterPage } from './components/runtime/RuntimePages';
import DiagnosticsPage from './components/runtime/DiagnosticsPage';
import MCPPage from './components/runtime/MCPPage';
import PluginPage from './components/runtime/PluginPage';
import {
  AgentDockNodeRequired,
  AgentDockNodeSelector,
  AgentDockNodesPanel,
  useAgentDockNodes,
} from './components/runtime/AgentDockNodes';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import './nexus.css';

type RuntimeSection = 'tasks' | 'skills' | 'plugins' | 'mcp' | 'diagnostics';
type Section = 'home' | 'recall' | 'templates' | RuntimeSection | 'settings';
type SettingsSection = 'account' | 'mcp' | 'ai' | 'system';


type RuntimeOverview = {
  ok: boolean;
  tasks?: { active_recent_24h?: number };
  skills?: { count?: number };
  mcp?: { count?: number };
  plugins?: { count?: number; available?: boolean };
};

type RuntimeNodeMetrics = {
  skills: number;
  mcp: number;
  plugins: number | null;
  activeRecent24h: number;
};

type RuntimeMetricsState = {
  data: Record<string, RuntimeNodeMetrics>;
  loading: boolean;
  errors: Record<string, string>;
};

type Resource<T> = { data: T; live: boolean; loading: boolean; error?: string };

type SectionMeta = { id: Section; label: string; icon: typeof Home; scope: string };
type RuntimeSectionMeta = { id: RuntimeSection; label: string; icon: typeof Home };
type NavGroup = { label: string; items: SectionMeta[] };

const RUNTIME_SECTIONS: RuntimeSectionMeta[] = [
  { id: 'tasks', label: 'Tasks', icon: ListChecks },
  { id: 'plugins', label: 'Plugin', icon: Package },
  { id: 'skills', label: 'Skill', icon: Wrench },
  { id: 'mcp', label: 'MCP', icon: Cable },
  { id: 'diagnostics', label: 'Diagnostics', icon: Activity },
];

const NAV: SectionMeta[] = [
  { id: 'home', label: 'Overview', icon: Home, scope: 'workspace' },
  { id: 'recall', label: 'Recall', icon: Database, scope: 'workspace' },
  { id: 'templates', label: 'Workflow', icon: FileJson, scope: 'workspace' },
  ...RUNTIME_SECTIONS.map((item) => ({ ...item, scope: 'runtime' })),
  { id: 'settings', label: 'Settings', icon: Settings, scope: 'system' },
];

const NAV_GROUPS: NavGroup[] = [
  { label: 'Workspace', items: NAV.filter((item) => item.scope === 'workspace') },
  { label: 'Runtime', items: NAV.filter((item) => item.scope === 'runtime') },
  { label: 'System', items: NAV.filter((item) => item.scope === 'system') },
];

const SETTINGS_SECTIONS: Array<{ id: SettingsSection; label: string; description: string; icon: typeof Settings }> = [
  { id: 'account', label: 'Account & sessions', description: 'Sign-in, security, and active sessions', icon: UserRound },
  { id: 'mcp', label: 'MCP access', description: 'Client address and access token', icon: Cable },
  { id: 'ai', label: 'AI & vectors', description: 'Models, Embedding, and indexes', icon: BrainCircuit },
  { id: 'system', label: 'System & nodes', description: 'AgentDock, nodes, and system status', icon: ServerCog },
];

function sectionFromHash(): Section {
  const section = window.location.hash.replace(/^#\/?/, '').split('/')[0];
  if (NAV.some((item) => item.id === section)) return section as Section;

  const params = new URLSearchParams(window.location.search);
  if (params.has('tab') || params.has('path') || params.has('prefix') || params.has('q')) return 'recall';
  return 'home';
}

function settingsSectionFromHash(): SettingsSection {
  const [, subsection] = window.location.hash.replace(/^#\/?/, '').split('/');
  return SETTINGS_SECTIONS.some((item) => item.id === subsection) ? subsection as SettingsSection : 'account';
}

function unpackAPI<T>(body: unknown, fallback: T): T {
  const value = body as { data?: unknown; items?: unknown };
  if (value && typeof value === 'object' && 'data' in value) return (value.data ?? fallback) as T;
  if (value && typeof value === 'object' && 'items' in value) return (value.items ?? fallback) as T;
  return (body ?? fallback) as T;
}

function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) return i18n.t('Your login session has expired. Please sign in again.');
  if (error instanceof ApiError && error.status === 403) return i18n.t('This account does not have permission to access this resource.');
  return error instanceof Error ? error.message : i18n.t('Failed to load Nexus data');
}

function useResource<T>(path: string, fallback: T, refreshToken: number): Resource<T> {
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  const [state, setState] = useState<Resource<T>>({ data: fallback, live: false, loading: true });
  useEffect(() => {
    let cancelled = false;
    setState((current) => ({ ...current, loading: true }));
    api<unknown>(path).then((body) => {
      if (!cancelled) setState({ data: unpackAPI<T>(body, fallbackRef.current), live: true, loading: false });
    }).catch((error) => {
      if (!cancelled) setState({ data: fallbackRef.current, live: false, loading: false, error: messageOf(error) });
    });
    return () => { cancelled = true; };
  }, [path, refreshToken]);
  return state;
}



export default function App() {
  const { t } = useTranslation();
  const [section, setSection] = useState<Section>(sectionFromHash);
  const [menuOpen, setMenuOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [session, setSession] = useState<WebSession | null>(null);
  const runtimeNodes = useAgentDockNodes(refreshToken);

  useEffect(() => {
    let cancelled = false;
    api<WebSessionResponse>('/v1/auth/session').then((result) => {
      if (cancelled) return;
      setSession(result.session);
      if (result.session.csrf_token) setCSRFToken(result.session.csrf_token);
      if (result.session.must_change_password) {
        const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        window.location.replace(`/change-password?return_to=${encodeURIComponent(returnTo)}`);
      }
    }).catch((error) => {
      if (!cancelled && error instanceof ApiError && error.status === 401) setSessionExpired(true);
    });
    const expired = () => setSessionExpired(true);
    window.addEventListener('nexus:session-expired', expired);
    return () => {
      cancelled = true;
      window.removeEventListener('nexus:session-expired', expired);
    };
  }, []);

  useEffect(() => {
    const onHash = () => {
      setSection(sectionFromHash());
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigate(next: Section) {
    window.location.hash = next;
    setSection(next);
    setMenuOpen(false);
  }

  const active = NAV.find((item) => item.id === section) ?? NAV[0];
  const sessionName = session?.display_name || session?.username || 'Admin';
  return (
    <div className="nexus-app min-h-screen bg-background text-foreground">
      <aside
        id="nexus-primary-navigation"
        className={cn(
          'nexus-sidebar flex h-screen flex-col border-r border-border bg-card px-3 py-4',
          menuOpen && 'is-open',
        )}
      >
        <div className="mb-4 flex items-center gap-2.5 px-2">
          <span
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-sm font-bold text-primary-foreground shadow-xs"
            aria-hidden="true"
          >
            N
          </span>
          <div className="min-w-0 leading-tight">
            <strong className="block truncate text-sm font-semibold text-foreground">NexusDock</strong>
            <small className="block truncate text-[11px] text-muted-foreground">AgentDock Console</small>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto md:hidden"
            aria-label={t('Close menu')}
            onClick={() => setMenuOpen(false)}
          >
            <X className="size-4" />
          </Button>
        </div>
        <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pr-0.5" aria-label={t('Primary navigation')}>
          {NAV_GROUPS.map((group) => (
            <div className="space-y-1" key={group.label}>
              <span className="block px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
                {group.label}
              </span>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = section === item.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => navigate(item.id)}
                      className={cn(
                        'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isActive
                          ? 'bg-primary/10 text-primary dark:bg-primary/15'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                      )}
                    >
                      <Icon className="size-4 shrink-0" />
                      <span className="truncate">{t(item.label)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>
      {menuOpen && (
        <button
          type="button"
          className="nexus-scrim fixed inset-0 z-35 bg-black/45 backdrop-blur-[1px]"
          aria-label={t('Close menu')}
          onClick={() => setMenuOpen(false)}
        />
      )}
      <main className="nexus-main flex min-w-0 flex-col">
        <header className="nexus-topbar sticky top-0 z-30 flex h-[60px] items-center gap-3 border-b border-border bg-card/95 px-4 backdrop-blur md:px-6">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="nexus-mobile-menu shrink-0"
            aria-label={t('Toggle menu')}
            aria-expanded={menuOpen}
            aria-controls="nexus-primary-navigation"
            onClick={() => setMenuOpen((value) => !value)}
          >
            {menuOpen ? <X className="size-4" /> : <Menu className="size-4" />}
          </Button>
          <div className="min-w-0">
            <span className="block truncate text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
              Nexus / {active.scope}
            </span>
            <h1 className="truncate text-base leading-tight font-semibold tracking-tight text-foreground md:text-lg">
              {t(active.label)}
            </h1>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <Badge variant="success" className="hidden gap-1.5 sm:inline-flex">
              <span className="size-1.5 rounded-full bg-emerald-500" />
              {t('Running')}
            </Badge>
            <ThemeToggle />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              title={t('Refresh')}
              aria-label={t('Refresh current page')}
              onClick={() => setRefreshToken((value) => value + 1)}
            >
              <RefreshCw className="size-4" />
            </Button>
            <button
              type="button"
              className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title={session?.username || t('Administrator session')}
              onClick={() => {
                window.location.hash = 'settings/account';
                setSection('settings');
                setMenuOpen(false);
              }}
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                {sessionName.charAt(0).toUpperCase()}
              </span>
              <span className="hidden max-w-[120px] truncate sm:inline">{sessionName}</span>
            </button>
          </div>
        </header>
        <div className="mx-auto w-full max-w-7xl px-4 py-5 sm:px-6 lg:px-7">
          {section === 'home' && <HomePage refreshToken={refreshToken} runtimeNodes={runtimeNodes} navigate={navigate} />}
          {section === 'recall' && <RecallWorkspace refreshToken={refreshToken} />}
          {section === 'templates' && <WorkflowTemplatesPage refreshToken={refreshToken} />}
          {isRuntimeSection(section) && <RuntimeContent active={section} refreshToken={refreshToken} runtimeNodes={runtimeNodes} />}
          {section === 'settings' && <SettingsPage refreshToken={refreshToken} runtimeNodes={runtimeNodes} />}
        </div>
      </main>
      {sessionExpired && <SessionExpiredDialog />}
    </div>
  );
}

function signInAgain() {
  const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.assign(`/login?return_to=${encodeURIComponent(returnTo)}`);
}

function SessionExpiredDialog() {
  const { t } = useTranslation();
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <span className="mb-1 grid size-10 place-items-center rounded-lg border border-border bg-muted text-foreground">
            <CircleAlert className="size-5" />
          </span>
          <AlertDialogTitle>{t('Session expired')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('The current page is preserved. Failed write operations will not be retried automatically.')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogAction className="w-full sm:w-auto" onClick={signInAgain}>
            {t('Sign in again')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

type RuntimeNodesState = ReturnType<typeof useAgentDockNodes>;

function useRuntimeNodeMetrics(runtimeNodes: RuntimeNodesState, refreshToken: number): RuntimeMetricsState {
  const onlineNodeIDs = runtimeNodes.nodes.filter((node) => node.enabled && node.online).map((node) => node.id).sort();
  const onlineNodeKey = onlineNodeIDs.join('|');
  const [state, setState] = useState<RuntimeMetricsState>({ data: {}, loading: true, errors: {} });

  useEffect(() => {
    if (runtimeNodes.loading) {
      setState((current) => ({ ...current, loading: true, errors: {} }));
      return undefined;
    }
    if (onlineNodeIDs.length === 0) {
      setState({ data: {}, loading: false, errors: {} });
      return undefined;
    }

    let cancelled = false;
    setState((current) => ({ ...current, loading: true, errors: {} }));
    const nodeIDs = onlineNodeKey.split('|').filter(Boolean);
    Promise.all(nodeIDs.map(async (nodeID) => {
      try {
        const summary = await api<RuntimeOverview>(`/v1/runtime/nodes/${encodeURIComponent(nodeID)}/overview`);
        return { nodeID, summary };
      } catch (error) {
        return { nodeID, error: messageOf(error) };
      }
    })).then((results) => {
      if (cancelled) return;
      const data: Record<string, RuntimeNodeMetrics> = {};
      const errors: Record<string, string> = {};
      for (const result of results) {
        if ('summary' in result && result.summary) {
          data[result.nodeID] = {
            skills: result.summary.skills?.count || 0,
            mcp: result.summary.mcp?.count || 0,
            plugins: result.summary.plugins?.available === false ? null : (result.summary.plugins?.count ?? 0),
            activeRecent24h: result.summary.tasks?.active_recent_24h || 0,
          };
        } else if ('error' in result && result.error) {
          errors[result.nodeID] = result.error;
        }
      }
      setState({ data, loading: false, errors });
    });
    return () => { cancelled = true; };
  }, [onlineNodeKey, refreshToken, runtimeNodes.loading]);

  return state;
}

function HomePage({ refreshToken, runtimeNodes, navigate }: { refreshToken: number; runtimeNodes: RuntimeNodesState; navigate: (section: Section) => void }) {
  const { t } = useTranslation();
  const system = useResource<SystemStatus>('/v1/system/status', { ok: false, service: 'nexusdock', version: 'dev', revision: 'unknown', database: 'unknown', schema_version: 0, nexus_data_dir: '', recall_repo_dir: '' }, refreshToken);
  const runtimeMetrics = useRuntimeNodeMetrics(runtimeNodes, refreshToken);
  const enabledNodes = runtimeNodes.nodes.filter((node) => node.enabled);
  const onlineNodes = enabledNodes.filter((node) => node.online);
  const offlineNodes = enabledNodes.filter((node) => !node.online);
  const runtimeErrors = Object.entries(runtimeMetrics.errors).map(([nodeID, message]) => {
    const node = runtimeNodes.nodes.find((item) => item.id === nodeID);
    const displayMessage = message === t('Request failed') || message === 'Request failed'
      ? t('Request failed. Check whether AgentDock and NexusDock need to be updated.')
      : message;
    return `${node?.name || nodeID}: ${displayMessage}`;
  });
  const serviceErrors = [system.error, runtimeNodes.error].filter(Boolean) as string[];
  const errors = [...serviceErrors, ...runtimeErrors];
  const systemBadgeVariant = system.data.ok ? 'success' : 'destructive';
  const nodesBadgeVariant = runtimeNodes.loading
    ? 'secondary'
    : offlineNodes.length > 0
      ? 'destructive'
      : enabledNodes.length > 0
        ? 'success'
        : 'secondary';
  const nodeSummary = runtimeNodes.loading ? t('Loading') : enabledNodes.length > 0 ? t('{{online}}/{{total}} online', { online: onlineNodes.length, total: enabledNodes.length }) : t('No nodes');
  const databaseAbnormal = system.live && !system.data.ok;
  const needsAttention = databaseAbnormal || offlineNodes.length > 0 || errors.length > 0;
  // 节点离线或单节点概览读取失败不代表 Nexus 核心服务异常，顶部状态只反映中心服务本身。
  const coreNeedsAttention = databaseAbnormal || serviceErrors.length > 0;

  return (
    <div className="grid gap-5">
      <Card className="gap-0 py-0">
        <CardContent className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-medium text-primary">{t('System overview')}</p>
            <h2 className="mt-1 text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
              {coreNeedsAttention ? t('Items need attention') : t('Running normally')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={systemBadgeVariant} className="gap-1.5">
              <span className="size-1.5 rounded-full bg-current" />
              Nexus
            </Badge>
            <Badge variant={nodesBadgeVariant} className="gap-1.5">
              <span className="size-1.5 rounded-full bg-current" />
              {t('Nodes {{summary}}', { summary: nodeSummary })}
            </Badge>
          </div>
        </CardContent>
      </Card>

      {serviceErrors.length > 0 && (
        <Alert tone="danger" title={t('Some data could not be loaded')}>
          {serviceErrors.join('; ')}
        </Alert>
      )}

      <NodeOverview runtimeNodes={runtimeNodes} runtimeMetrics={runtimeMetrics} />

      {needsAttention && (
        <Card className="gap-4 py-5">
          <CardHeader className="px-5">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-red-200/80 bg-red-50/70 text-red-700 dark:border-red-900/70 dark:bg-red-950/35 dark:text-red-300">
                <CircleAlert className="size-4" />
              </span>
              <div className="min-w-0">
                <CardTitle className="text-base">{t('Needs attention')}</CardTitle>
                <CardDescription className="mt-1">
                  {t('Only issues that affect normal use are shown')}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-2 px-5">
            {databaseAbnormal && (
              <button
                type="button"
                onClick={() => navigate('settings')}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-card/60 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Badge variant="destructive">{t('Abnormal')}</Badge>
                <span className="min-w-0 flex-1">
                  <strong className="block truncate text-sm font-medium text-foreground">
                    {t('Database abnormal')}
                  </strong>
                  <small className="block truncate text-xs text-muted-foreground">
                    {system.data.database || 'unknown'}
                  </small>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            )}
            {offlineNodes.map((node) => (
              <button
                type="button"
                key={node.id}
                onClick={() => { window.location.hash = 'settings/system'; }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-card/60 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Badge variant="destructive">{t('Offline')}</Badge>
                <strong className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {node.name}
                </strong>
                <small className="shrink-0 text-xs text-muted-foreground">
                  {formatTime(node.last_seen_at, { compact: true })}
                </small>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
            ))}
            {errors.map((message) => (
              <Alert tone="danger" key={message}>
                {message}
              </Alert>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function NodeOverview({ runtimeNodes, runtimeMetrics }: { runtimeNodes: RuntimeNodesState; runtimeMetrics: RuntimeMetricsState }) {
  const { t } = useTranslation();
  const onlineCount = runtimeNodes.nodes.filter((node) => node.enabled && node.online).length;
  const orderedNodes = [
    ...runtimeNodes.nodes.filter((node) => node.enabled),
    ...runtimeNodes.nodes.filter((node) => !node.enabled),
  ];

  return (
    <Card className="gap-4 py-5">
      <CardHeader className="px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
              <ServerCog className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base">{t('AgentDock nodes')}</CardTitle>
              <CardDescription className="mt-1">
                {runtimeNodes.loading
                  ? t('Loading node status…')
                  : t('{{count}} nodes · {{online}} online', { count: runtimeNodes.nodes.length, online: onlineCount })}
              </CardDescription>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 self-start sm:self-auto"
            onClick={() => { window.location.hash = 'settings/system'; }}
          >
            {t('Manage nodes')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="px-5">
        {runtimeNodes.loading && runtimeNodes.nodes.length === 0 ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        ) : runtimeNodes.nodes.length === 0 ? (
          <EmptyState
            icon={ServerCog}
            title={t('No AgentDock nodes have been paired.')}
            action={(
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => { window.location.hash = 'settings/system'; }}
              >
                {t('Manage nodes')}
              </Button>
            )}
          />
        ) : (
          <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
            {orderedNodes.map((node) => {
              const statusVariant = !node.enabled ? 'secondary' : node.online ? 'success' : 'destructive';
              const statusLabel = !node.enabled ? t('Node disabled') : node.online ? t('Online') : t('Offline');
              const metrics = runtimeMetrics.data[node.id];
              const metricValue = (value?: number | null) => {
                if (!node.enabled || !node.online) return '—';
                if (runtimeMetrics.loading && !metrics) return t('Loading');
                if (!metrics || value == null) return '—';
                return String(value);
              };
              return (
                <article
                  key={node.id}
                  className="grid gap-3 bg-card/60 px-4 py-3.5 transition-colors hover:bg-muted/20 lg:grid-cols-[minmax(190px,1fr)_minmax(0,2.5fr)_auto] lg:items-center lg:gap-5"
                >
                  <div className="flex min-w-0 items-center justify-between gap-3 lg:justify-start">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                        <ServerCog className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <strong className="block truncate text-sm font-semibold text-foreground">
                          {node.name}
                        </strong>
                        <small className="mt-0.5 block truncate text-xs text-muted-foreground">
                          {nodePlatformLabel(node.os, node.arch)}
                          {!node.online && node.last_seen_at
                            ? ` · ${t('Last online')} ${formatTime(node.last_seen_at, { compact: true })}`
                            : ''}
                        </small>
                      </div>
                    </div>
                    <Badge variant={statusVariant} className="gap-1.5 lg:hidden">
                      <span className="size-1.5 rounded-full bg-current" />
                      {statusLabel}
                    </Badge>
                  </div>

                  <dl className="grid grid-cols-3 gap-x-4 gap-y-2.5 sm:grid-cols-6">
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">AgentDock</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {node.version ? `v${node.version}` : t('Unknown')}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">Skill</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {metricValue(metrics?.skills)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">MCP</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {metricValue(metrics?.mcp)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">Plugin</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {metricValue(metrics?.plugins)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('In progress (24h)')}</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {metricValue(metrics?.activeRecent24h)}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Tools')}</dt>
                      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">
                        {t('{{count}} tools', { count: node.capabilities?.length || 0 })}
                      </dd>
                    </div>
                  </dl>

                  <div className="hidden justify-end lg:flex">
                    <Badge variant={statusVariant} className="gap-1.5">
                      <span className="size-1.5 rounded-full bg-current" />
                      {statusLabel}
                    </Badge>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function nodePlatformLabel(os?: string, arch?: string): string {
  const osLabel = os === 'darwin' ? 'macOS' : os === 'windows' ? 'Windows' : os === 'linux' ? 'Linux' : os || '';
  return [osLabel, arch].filter(Boolean).join(' / ') || i18n.t('Waiting for first connection');
}

function isRuntimeSection(section: Section): section is RuntimeSection {
  return RUNTIME_SECTIONS.some((item) => item.id === section);
}

function RuntimeContent({ active, refreshToken, runtimeNodes }: {
  active: RuntimeSection;
  refreshToken: number;
  runtimeNodes: RuntimeNodesState;
}) {
  const { t } = useTranslation();
  const [mcpAddOpen, setMCPAddOpen] = useState(false);

  useEffect(() => {
    setMCPAddOpen(false);
  }, [active, runtimeNodes.selectedNodeID]);

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-xs">
      <AgentDockNodeSelector nodes={runtimeNodes.nodes} selectedNodeID={runtimeNodes.selectedNodeID} onSelect={runtimeNodes.selectNode} />
      {runtimeNodes.selectedNode && (
        <Badge variant={runtimeNodes.selectedNode.online ? 'success' : 'destructive'}>
          {runtimeNodes.selectedNode.online ? t('Online') : t('Offline')}
          {runtimeNodes.selectedNode.os ? ` · ${runtimeNodes.selectedNode.os}/${runtimeNodes.selectedNode.arch}` : ''}
        </Badge>
      )}
      {active === 'mcp' && runtimeNodes.selectedNode && (
        <Button type="button" size="sm" onClick={() => setMCPAddOpen(true)} className="ml-auto">
          <CirclePlus className="size-4" />
          {t('Add MCP')}
        </Button>
      )}
    </div>
    {!runtimeNodes.selectedNode && (
      <AgentDockNodeRequired>
        <Button type="button" size="sm" onClick={() => { window.location.hash = 'settings/system'; }}>
          {t('Manage nodes')}
        </Button>
      </AgentDockNodeRequired>
    )}
    {active === 'tasks' && runtimeNodes.selectedNode && <TaskCenterPage key={runtimeNodes.selectedNode.id} nodeID={runtimeNodes.selectedNode.id} refreshToken={refreshToken} />}
    {active === 'skills' && runtimeNodes.selectedNode && <SkillsPage key={runtimeNodes.selectedNode.id} nodeID={runtimeNodes.selectedNode.id} refreshToken={refreshToken} />}
    {active === 'plugins' && runtimeNodes.selectedNode && <PluginPage key={runtimeNodes.selectedNode.id} nodeID={runtimeNodes.selectedNode.id} refreshToken={refreshToken} />}
    {active === 'mcp' && runtimeNodes.selectedNode && <MCPPage key={runtimeNodes.selectedNode.id} nodeID={runtimeNodes.selectedNode.id} refreshToken={refreshToken} addOpen={mcpAddOpen} onAddOpenChange={setMCPAddOpen} />}
    {active === 'diagnostics' && runtimeNodes.selectedNode && <DiagnosticsPage key={runtimeNodes.selectedNode.id} nodeID={runtimeNodes.selectedNode.id} online={runtimeNodes.selectedNode.online} refreshToken={refreshToken} />}
  </section>;
}

function SettingsPage({ refreshToken, runtimeNodes }: { refreshToken: number; runtimeNodes: RuntimeNodesState }) {
  const { t } = useTranslation();
  const [active, setActive] = useState<SettingsSection>(settingsSectionFromHash);

  useEffect(() => {
    const onHash = () => setActive(settingsSectionFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigate(next: SettingsSection) {
    window.location.hash = `settings/${next}`;
    setActive(next);
  }

  return (
    <section className="grid items-start gap-5 md:grid-cols-[240px_minmax(0,1fr)]">
      <nav
        aria-label={t('Settings categories')}
        className="grid grid-cols-2 gap-1.5 rounded-xl border border-border bg-card p-1.5 shadow-xs sm:grid-cols-4 md:sticky md:top-20 md:grid-cols-1"
      >
        {SETTINGS_SECTIONS.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => navigate(item.id)}
              className={cn(
                'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'bg-primary text-primary-foreground shadow-xs'
                  : 'text-foreground hover:bg-muted/60',
              )}
            >
              <span
                className={cn(
                  'hidden size-8 shrink-0 place-items-center rounded-md md:grid',
                  isActive ? 'bg-primary-foreground/15 text-primary-foreground' : 'bg-muted text-muted-foreground',
                )}
              >
                <Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <strong className="block truncate text-xs font-semibold md:text-sm">{t(item.label)}</strong>
                <small
                  className={cn(
                    'hidden truncate text-[11px] md:block',
                    isActive ? 'text-primary-foreground/80' : 'text-muted-foreground',
                  )}
                >
                  {t(item.description)}
                </small>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="min-w-0">
        {active === 'account' && (
          <div className="grid max-w-4xl gap-4">
            <LanguageSettingsPanel />
            <AccountSecurity refreshToken={refreshToken} />
          </div>
        )}
        {active === 'mcp' && <MCPAccessPanel refreshToken={refreshToken} />}
        {active === 'ai' && <AISettingsPanel refreshToken={refreshToken} />}
        {active === 'system' && <SystemSettingsPage refreshToken={refreshToken} runtimeNodes={runtimeNodes} />}
      </div>
    </section>
  );
}

function SystemSettingsPage({ refreshToken, runtimeNodes }: { refreshToken: number; runtimeNodes: RuntimeNodesState }) {
  const { t } = useTranslation();
  const system = useResource<SystemStatus>('/v1/system/status', { ok: false, service: 'nexusdock', version: 'dev', revision: 'unknown', database: 'unknown', schema_version: 0, nexus_data_dir: '', recall_repo_dir: '' }, refreshToken);

  return (
    <section className="grid max-w-4xl gap-4">
      <AgentDockNodesPanel
        nodes={runtimeNodes.nodes}
        selectedNodeID={runtimeNodes.selectedNodeID}
        loading={runtimeNodes.loading}
        error={runtimeNodes.error}
        onReload={runtimeNodes.reload}
        onSelect={runtimeNodes.selectNode}
      />
      <Card className="gap-4 py-5">
        <CardHeader className="px-5">
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
              <Activity className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle className="text-base">{t('System')}</CardTitle>
              <CardDescription className="mt-1">{t('Runtime status and data locations')}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
              <span className="text-xs font-medium text-muted-foreground">{t('Service')}</span>
              <Badge variant={system.data.ok ? 'success' : 'destructive'}>
                {system.data.service || 'nexusdock'}
              </Badge>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
              <span className="text-xs font-medium text-muted-foreground">{t('Database')}</span>
              <Badge variant={system.data.database === 'ok' ? 'success' : 'destructive'}>
                {system.data.database || 'unknown'}
              </Badge>
            </div>
          </div>

          <dl className="grid gap-2.5 rounded-lg border border-border bg-muted/20 p-3.5 text-xs sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Version')}</dt>
              <dd className="mt-0.5 truncate font-mono text-foreground">{system.data.version || 'dev'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Revision')}</dt>
              <dd className="mt-0.5 truncate font-mono text-foreground">{system.data.revision || 'unknown'}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-medium text-muted-foreground">Schema</dt>
              <dd className="mt-0.5 font-mono text-foreground">{String(system.data.schema_version || 0)}</dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Nexus data')}</dt>
              <dd className="mt-0.5 break-all font-mono text-foreground">{system.data.nexus_data_dir || t('None')}</dd>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Recall repository')}</dt>
              <dd className="mt-0.5 break-all font-mono text-foreground">{system.data.recall_repo_dir || t('None')}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}
