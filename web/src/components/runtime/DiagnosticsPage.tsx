import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, Check, CircleAlert, Copy, RefreshCw, WifiOff } from 'lucide-react';
import type { RuntimeDiagnosticCall, RuntimeDiagnosticStage, RuntimeDiagnosticsResponse } from '../../api/generated';
import { ApiError, api } from '../../api/client';
import { formatTime } from '../../lib/time';
import MobileDrilldownBar from '../MobileDrilldownBar';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type Props = {
  nodeID: string;
  online: boolean;
  refreshToken: number;
};

type DiagnosticsState = {
  data: RuntimeDiagnosticsResponse;
  loading: boolean;
  error?: string;
  unsupported: boolean;
};

const emptyDiagnostics: RuntimeDiagnosticsResponse = {
  ok: false,
  node_id: '',
  items: [],
  count: 0,
  source: 'agentdock-runtime-api',
};

function formatDuration(value: number): string {
  if (!Number.isFinite(value)) return '—';
  if (value < 1000) return `${value.toFixed(value < 10 ? 1 : 0)} ms`;
  return `${(value / 1000).toFixed(value < 10_000 ? 2 : 1)} s`;
}

function stageLabel(stage: RuntimeDiagnosticStage['name'], t: ReturnType<typeof useTranslation>['t']): string {
  switch (stage) {
    case 'mcp.refresh': return t('MCP refresh');
    case 'mcp.remote_call': return t('MCP remote call');
    case 'command.start': return t('Command start');
    case 'command.foreground_wait': return t('Foreground wait');
    default: return stage;
  }
}

function sourceLabel(source: RuntimeDiagnosticCall['source'], t: ReturnType<typeof useTranslation>['t']): string {
  if (source === 'nexus') return 'Nexus';
  if (source === 'mcp') return 'MCP';
  return t('Internal');
}

function loadErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return `${error.code || error.status}: ${error.message}`;
  return error instanceof Error ? error.message : fallback;
}

export default function DiagnosticsPage({ nodeID, online, refreshToken }: Props) {
  const { t } = useTranslation();
  const [reloadToken, setReloadToken] = useState(0);
  const [selectedID, setSelectedID] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [copiedTraceID, setCopiedTraceID] = useState('');
  const [state, setState] = useState<DiagnosticsState>({
    data: emptyDiagnostics,
    loading: false,
    unsupported: false,
  });

  useEffect(() => {
    if (!online) {
      setState({ data: emptyDiagnostics, loading: false, unsupported: false });
      return undefined;
    }

    let cancelled = false;
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true, error: undefined, unsupported: false }));

    api<RuntimeDiagnosticsResponse>(
      `/v1/runtime/nodes/${encodeURIComponent(nodeID)}/diagnostics`,
      { signal: controller.signal },
    ).then((data) => {
      if (!cancelled) setState({ data, loading: false, unsupported: false });
    }).catch((error) => {
      if (cancelled) return;
      const unsupported = error instanceof ApiError
        && (error.status === 501 || error.code === 'AGENTDOCK_DIAGNOSTICS_UNSUPPORTED');
      setState({
        data: emptyDiagnostics,
        loading: false,
        unsupported,
        error: unsupported ? undefined : loadErrorMessage(error, t('Failed to load diagnostics')),
      });
    });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [nodeID, online, refreshToken, reloadToken, t]);

  const selected = useMemo(
    () => state.data.items.find((item) => item.id === selectedID) || state.data.items[0],
    [selectedID, state.data.items],
  );

  useEffect(() => {
    if (!selected) setMobileDetailOpen(false);
  }, [selected]);

  if (!online) {
    return (
      <Card className="py-2">
        <CardContent className="p-4">
          <EmptyState
            icon={WifiOff}
            title={t('Node offline')}
            description={t('Recent diagnostics are kept in the device memory and can be read again after the node reconnects.')}
          />
        </CardContent>
      </Card>
    );
  }

  if (state.unsupported) {
    return (
      <Card className="py-2">
        <CardContent className="p-4">
          <EmptyState
            icon={CircleAlert}
            title={t('Remote diagnostics unavailable')}
            description={t('This AgentDock version does not support remote runtime diagnostics. Please update AgentDock.')}
          />
        </CardContent>
      </Card>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-xs">
        <div className="min-w-0">
          <strong className="block text-sm font-semibold text-foreground">{t('Recent calls')}</strong>
          <span className="block text-xs text-muted-foreground">
            {t('Read on demand from this node memory; Nexus does not store call history.')}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={state.loading}
          onClick={() => setReloadToken((value) => value + 1)}
        >
          <RefreshCw className={cn('size-3.5', state.loading && 'animate-spin')} />
          {t('Refresh')}
        </Button>
      </div>

      {state.error && <Alert tone="danger">{state.error}</Alert>}

      {state.loading && state.data.items.length === 0 && (
        <Card className="py-5">
          <CardContent className="space-y-2.5 px-5">
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
            <Skeleton className="h-12 w-full rounded-lg" />
          </CardContent>
        </Card>
      )}

      {!state.loading && !state.error && state.data.items.length === 0 && (
        <Card className="py-2">
          <CardContent className="p-4">
            <EmptyState icon={Activity} title={t('No recent calls on this node.')} />
          </CardContent>
        </Card>
      )}

      {state.data.items.length > 0 && (
        <section className="grid items-start gap-4 md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[340px_minmax(0,1fr)]">
          <Card
            className={cn(
              'gap-0 overflow-hidden py-0',
              mobileDetailOpen ? 'hidden md:flex' : 'flex',
            )}
          >
            <div className="divide-y divide-border/70 md:max-h-[calc(100vh-250px)] md:overflow-y-auto">
              {state.data.items.map((call) => {
                const isSelected = selected?.id === call.id;
                return (
                  <button
                    type="button"
                    key={call.id}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedID(call.id);
                      setMobileDetailOpen(true);
                    }}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-1.5 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                      isSelected
                        ? 'bg-primary/[0.07] dark:bg-primary/15'
                        : 'hover:bg-muted/40',
                    )}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <strong className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {call.tool}
                      </strong>
                      <Badge variant={call.success ? 'success' : 'destructive'} className="shrink-0">
                        {call.success ? t('Success') : t('Failed')}
                      </Badge>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                      <time>{formatTime(call.started_at, { seconds: true, compact: true })}</time>
                      <span className="font-mono">{formatDuration(call.duration_ms)}</span>
                      <span>{sourceLabel(call.source, t)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          <div className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
            {selected && (
              <MobileDrilldownBar
                label={t('Call details')}
                title={selected.tool}
                meta={selected.success ? t('Success') : t('Failed')}
                backLabel={t('Back to recent calls')}
                onBack={() => setMobileDetailOpen(false)}
              />
            )}
            {selected && (
              <Card className="gap-5 py-5">
                <CardHeader className="border-b border-border/70 px-5 pb-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                        {t('Runtime call')}
                      </span>
                      <CardTitle className="mt-1 break-all text-base font-semibold">
                        {selected.tool}
                      </CardTitle>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {formatTime(selected.started_at, { seconds: true })}
                      </p>
                    </div>
                    <Badge variant={selected.success ? 'success' : 'destructive'} className="px-2.5 py-1">
                      {selected.success ? t('Success') : t('Failed')}
                    </Badge>
                  </div>
                </CardHeader>

                <CardContent className="space-y-5 px-5">
                  <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Duration')}</dt>
                      <dd className="mt-1 font-mono text-sm font-semibold text-foreground">
                        {formatDuration(selected.duration_ms)}
                      </dd>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Source')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-foreground">
                        {sourceLabel(selected.source, t)}
                      </dd>
                    </div>
                    {!selected.success && selected.error_code && (
                      <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                        <dt className="text-[11px] font-medium text-muted-foreground">{t('Error code')}</dt>
                        <dd className="mt-1">
                          <code className="break-all font-mono text-xs font-medium text-destructive">
                            {selected.error_code}
                          </code>
                        </dd>
                      </div>
                    )}
                    {!selected.success && selected.error_category && (
                      <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                        <dt className="text-[11px] font-medium text-muted-foreground">{t('Error category')}</dt>
                        <dd className="mt-1 text-sm font-medium text-foreground">
                          {selected.error_category}
                        </dd>
                      </div>
                    )}
                  </dl>

                  <section className="space-y-3">
                    <header className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold tracking-wide text-foreground uppercase">
                        {t('Stages')}
                      </span>
                      <Badge variant="secondary">{selected.stages?.length || 0}</Badge>
                    </header>

                    {!selected.stages?.length ? (
                      <p className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
                        {t('No stage details for this call.')}
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {selected.stages.map((stage, index) => {
                          const maxDuration = Math.max(...(selected.stages || []).map((item) => item.duration_ms), 1);
                          const width = Math.max(2, Math.min(100, (stage.duration_ms / maxDuration) * 100));
                          return (
                            <div
                              key={`${stage.name}-${index}`}
                              className="space-y-1.5 rounded-lg border border-border/80 bg-muted/20 px-3.5 py-2.5"
                            >
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-medium text-foreground">{stageLabel(stage.name, t)}</span>
                                <strong className="font-mono font-semibold text-foreground">
                                  {formatDuration(stage.duration_ms)}
                                </strong>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                                <span
                                  style={{ width: `${width}%` }}
                                  className={cn(
                                    'block h-full rounded-full transition-all',
                                    stage.success ? 'bg-emerald-500' : 'bg-destructive',
                                  )}
                                />
                              </div>
                              <small className="block font-mono text-[11px] text-muted-foreground">
                                {t('Starts at +{{offset}} ms', { offset: stage.started_offset_ms.toFixed(1) })}
                              </small>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {selected.trace_id && (
                    <details className="rounded-lg border border-border bg-muted/20 px-3.5 py-2.5 text-xs">
                      <summary className="cursor-pointer font-medium text-foreground select-none">
                        {t('Advanced information')}
                      </summary>
                      <div className="mt-3 flex items-center gap-2 border-t border-border/70 pt-3">
                        <span className="shrink-0 text-muted-foreground">{t('Trace ID')}</span>
                        <code
                          title={selected.trace_id}
                          className="min-w-0 flex-1 truncate rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-foreground"
                        >
                          {selected.trace_id}
                        </code>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-sm"
                          aria-label={t('Copy Trace ID')}
                          title={t('Copy Trace ID')}
                          onClick={() => {
                            void navigator.clipboard.writeText(selected.trace_id || '').then(() => {
                              setCopiedTraceID(selected.trace_id || '');
                              window.setTimeout(() => setCopiedTraceID(''), 1600);
                            });
                          }}
                        >
                          {copiedTraceID === selected.trace_id ? (
                            <Check className="size-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    </details>
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </section>
      )}
    </section>
  );
}
