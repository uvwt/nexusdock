import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Cable, Package, Search, Terminal, Wrench } from 'lucide-react';
import { ApiError, api } from '../../api/client';
import { formatTime } from '../../lib/time';
import MobileDrilldownBar from '../MobileDrilldownBar';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type PluginProvenance = {
  origin: string;
  ref?: string;
  revision?: string;
  subdir?: string;
};

type PluginSummary = {
  name: string;
  version: string;
  enabled: boolean;
  package_digest: string;
  provenance?: PluginProvenance;
  format: string;
  skill_count: number;
  mcp_count: number;
};

type PluginSkill = { name: string; description?: string; path: string; content_digest: string };
type PluginMCP = {
  name: string;
  description?: string;
  transport: string;
  url?: string;
  command?: string;
  cwd?: string;
  runtime_name?: string;
};

type PluginDetail = PluginSummary & {
  description?: string;
  installed_at: string;
  skills: PluginSkill[];
  mcp: PluginMCP[];
  executables: string[];
  warnings: string[];
};

type PluginListResponse = { ok: boolean; items: PluginSummary[]; count: number };
type PluginDetailResponse = { ok: boolean; plugin: PluginDetail };

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return `${error.code || error.status}: ${error.message}`;
  return error instanceof Error ? error.message : fallback;
}

function shortDigest(value: string): string {
  if (!value) return '—';
  return value.length > 18 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value;
}

// 从 Skill / MCP 页的 #plugins/<name> 链接进入时预选对应插件，形成双向联动。
function pluginSelectionFromHash(): string {
  const [section, encodedName] = window.location.hash.replace(/^#\/?/, '').split('/');
  if (section !== 'plugins' || !encodedName) return '';
  try {
    return decodeURIComponent(encodedName);
  } catch {
    return '';
  }
}

function pluginSkillHref(pluginName: string, skillName: string): string {
  return `#skills/plugin/${encodeURIComponent(pluginName)}/${encodeURIComponent(skillName)}`;
}

function pluginMCPHref(mcp: PluginMCP): string {
  return `#mcp/${encodeURIComponent(mcp.runtime_name || mcp.name)}`;
}

export default function PluginPage({ nodeID, refreshToken }: { nodeID: string; refreshToken: number }) {
  const { t } = useTranslation();
  const runtimeBase = `/v1/runtime/nodes/${encodeURIComponent(nodeID)}`;
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [selectedName, setSelectedName] = useState(pluginSelectionFromHash);
  const [detail, setDetail] = useState<PluginDetail | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() => Boolean(pluginSelectionFromHash()));
  const detailRequestRef = useRef(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setListError('');
    api<PluginListResponse>(`${runtimeBase}/plugins`)
      .then((result) => {
        if (!active) return;
        setPlugins(result.items || []);
        setSelectedName((current) => (result.items?.some((item) => item.name === current) ? current : result.items?.[0]?.name || ''));
      })
      .catch((error) => {
        if (active) setListError(errorMessage(error, t('Failed to load Plugins')));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [nodeID, refreshToken, runtimeBase, t]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return plugins;
    return plugins.filter((plugin) => [
      plugin.name, plugin.version, plugin.provenance?.origin, plugin.provenance?.ref, plugin.provenance?.revision,
      plugin.provenance?.subdir, plugin.format,
    ].filter(Boolean).join(' ').toLowerCase().includes(needle));
  }, [plugins, query]);

  const selected = filtered.find((plugin) => plugin.name === selectedName) || filtered[0] || null;

  useEffect(() => {
    const name = selected?.name || '';
    setDetail(null);
    setDetailError('');
    if (!name) return;
    const requestID = ++detailRequestRef.current;
    api<PluginDetailResponse>(`${runtimeBase}/plugins/${encodeURIComponent(name)}`)
      .then((result) => {
        if (requestID === detailRequestRef.current && result.plugin) {
          setDetail({
            ...result.plugin,
            skills: result.plugin.skills || [],
            mcp: result.plugin.mcp || [],
            executables: result.plugin.executables || [],
            warnings: result.plugin.warnings || [],
          });
        }
      })
      .catch((error) => {
        if (requestID === detailRequestRef.current) setDetailError(errorMessage(error, t('Failed to load Plugin details')));
      });
  }, [runtimeBase, selected?.name, t]);

  return (
    <section className="grid items-start gap-4 md:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card
        className={cn(
          'gap-0 overflow-hidden py-0',
          mobileDetailOpen ? 'hidden md:flex' : 'flex',
        )}
      >
        <header className="space-y-3 border-b border-border/70 p-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                PLUGINS
              </span>
              <strong className="text-base font-semibold text-foreground">{filtered.length}</strong>
            </div>
            <small className="text-xs text-muted-foreground">
              {t('Total {{count}}', { count: plugins.length })}
            </small>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label={t('Search Plugin')}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setMobileDetailOpen(false);
              }}
              placeholder={t('Search Plugin name or provenance')}
              className="pl-8"
            />
          </div>
        </header>

        {listError && (
          <div className="p-3">
            <Alert tone="danger">{listError}</Alert>
          </div>
        )}

        <div className="divide-y divide-border/60 md:max-h-[calc(100vh-270px)] md:overflow-y-auto">
          {loading ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
            </div>
          ) : filtered.length === 0 ? (
            <p className="px-4 py-8 text-center text-xs text-muted-foreground">
              {plugins.length === 0 ? t('No Plugins installed.') : t('No matching Plugins.')}
            </p>
          ) : (
            filtered.map((plugin) => {
              const isSelected = selected?.name === plugin.name;
              return (
                <button
                  type="button"
                  key={plugin.name}
                  aria-pressed={isSelected}
                  onClick={() => {
                    setSelectedName(plugin.name);
                    setMobileDetailOpen(true);
                  }}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                    isSelected
                      ? 'bg-primary/[0.07] dark:bg-primary/15'
                      : 'hover:bg-muted/40',
                  )}
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                    <Package className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-sm font-medium text-foreground">
                      {plugin.name}
                    </strong>
                    <small className="block truncate text-xs text-muted-foreground">
                      v{plugin.version} · {plugin.skill_count} Skill · {plugin.mcp_count} MCP
                    </small>
                  </span>
                  <Badge variant={plugin.enabled ? 'success' : 'secondary'} className="shrink-0">
                    {plugin.enabled ? t('Enabled') : t('Disabled')}
                  </Badge>
                </button>
              );
            })
          )}
        </div>
      </Card>

      <div className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
        {selected && (
          <MobileDrilldownBar
            label="Plugin"
            title={selected.name}
            meta={selected.enabled ? t('Enabled') : t('Disabled')}
            backLabel={t('Back to Plugin list')}
            onBack={() => setMobileDetailOpen(false)}
          />
        )}

        {!selected ? (
          <Card className="py-2">
            <CardContent className="p-4">
              <EmptyState icon={Package} title={t('Please select a Plugin.')} />
            </CardContent>
          </Card>
        ) : (
          <Card className="gap-5 py-5">
            <CardHeader className="border-b border-border/70 px-5 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                    PLUGIN
                  </span>
                  <CardTitle className="mt-1 text-lg font-semibold">{selected.name}</CardTitle>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {detail?.description || t('No description provided.')}
                  </p>
                </div>
                <Badge variant={selected.enabled ? 'success' : 'secondary'} className="shrink-0">
                  {selected.enabled ? t('Enabled') : t('Disabled')}
                </Badge>
              </div>
            </CardHeader>

            <CardContent className="space-y-5 px-5">
              {detailError && <Alert tone="danger">{detailError}</Alert>}
              {!detail && !detailError && (
                <div className="space-y-2">
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-24 w-full rounded-lg" />
                </div>
              )}

              <section
                aria-label={t('Plugin summary')}
                className="grid grid-cols-2 gap-3 sm:grid-cols-4"
              >
                <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">{t('Version')}</span>
                  <strong className="mt-1 block truncate font-mono text-sm font-semibold text-foreground">
                    {selected.version}
                  </strong>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">Skill</span>
                  <strong className="mt-1 block text-sm font-semibold text-foreground">
                    {detail?.skills.length ?? selected.skill_count}
                  </strong>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">MCP</span>
                  <strong className="mt-1 block text-sm font-semibold text-foreground">
                    {detail?.mcp.length ?? selected.mcp_count}
                  </strong>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                  <span className="block text-[11px] font-medium text-muted-foreground">{t('Format')}</span>
                  <strong className="mt-1 block truncate text-sm font-semibold text-foreground">
                    {detail?.format || selected.format}
                  </strong>
                </div>
              </section>

              <section className="space-y-2.5">
                <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {t('Provenance & installation')}
                </h4>
                <dl className="grid gap-3 rounded-lg border border-border bg-muted/20 p-3.5 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Origin')}</dt>
                    <dd
                      title={selected.provenance?.origin}
                      className="mt-0.5 truncate font-mono text-xs text-foreground"
                    >
                      {selected.provenance?.origin || t('Local Portable package')}
                    </dd>
                  </div>
                  {selected.provenance?.ref && (
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Ref')}</dt>
                      <dd className="mt-0.5 truncate font-mono text-xs text-foreground">
                        {selected.provenance.ref}
                      </dd>
                    </div>
                  )}
                  {selected.provenance?.revision && (
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Revision')}</dt>
                      <dd className="mt-0.5 truncate font-mono text-xs text-foreground">
                        {selected.provenance.revision}
                      </dd>
                    </div>
                  )}
                  {selected.provenance?.subdir && (
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Subdirectory')}</dt>
                      <dd className="mt-0.5 truncate font-mono text-xs text-foreground">
                        {selected.provenance.subdir}
                      </dd>
                    </div>
                  )}
                  {detail?.installed_at && (
                    <div className="min-w-0">
                      <dt className="text-[11px] font-medium text-muted-foreground">{t('Installed at')}</dt>
                      <dd className="mt-0.5 text-xs text-foreground">{formatTime(detail.installed_at)}</dd>
                    </div>
                  )}
                  <div className="min-w-0">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Package digest')}</dt>
                    <dd
                      title={selected.package_digest}
                      className="mt-0.5 truncate font-mono text-xs text-foreground"
                    >
                      {shortDigest(selected.package_digest)}
                    </dd>
                  </div>
                </dl>
              </section>

              {detail && (
                <section className="space-y-2.5">
                  <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    {t('Components')}
                  </h4>
                  <div className="grid gap-3 lg:grid-cols-2">
                    <div className="overflow-hidden rounded-xl border border-border bg-card">
                      <header className="flex items-center gap-2 border-b border-border/70 bg-muted/30 px-3.5 py-2.5 text-xs font-semibold text-foreground">
                        <Wrench className="size-3.5 text-muted-foreground" />
                        <span>Skill</span>
                        <Badge variant="secondary" className="ml-auto">{detail.skills.length}</Badge>
                      </header>
                      {detail.skills.length === 0 ? (
                        <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
                          {t('No Skill components.')}
                        </p>
                      ) : (
                        <div className="divide-y divide-border/60">
                          {detail.skills.map((skill) => (
                            <a
                              href={pluginSkillHref(selected.name, skill.name)}
                              key={skill.name}
                              className="group flex items-center gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-muted/40"
                            >
                              <span className="min-w-0 flex-1">
                                <strong className="block truncate text-xs font-semibold text-foreground group-hover:text-primary">
                                  {skill.name}
                                </strong>
                                <small className="block truncate text-[11px] text-muted-foreground">
                                  {skill.description || skill.path}
                                </small>
                              </span>
                              <code className="hidden max-w-[120px] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:block">
                                {skill.path}
                              </code>
                              <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="overflow-hidden rounded-xl border border-border bg-card">
                      <header className="flex items-center gap-2 border-b border-border/70 bg-muted/30 px-3.5 py-2.5 text-xs font-semibold text-foreground">
                        <Cable className="size-3.5 text-muted-foreground" />
                        <span>MCP</span>
                        <Badge variant="secondary" className="ml-auto">{detail.mcp.length}</Badge>
                      </header>
                      {detail.mcp.length === 0 ? (
                        <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
                          {t('No MCP components.')}
                        </p>
                      ) : (
                        <div className="divide-y divide-border/60">
                          {detail.mcp.map((mcp) => (
                            <a
                              href={pluginMCPHref(mcp)}
                              key={mcp.name}
                              className="group flex items-center gap-2.5 px-3.5 py-2.5 transition-colors hover:bg-muted/40"
                            >
                              <span className="min-w-0 flex-1">
                                <strong className="block truncate text-xs font-semibold text-foreground group-hover:text-primary">
                                  {mcp.name}
                                </strong>
                                <small className="block truncate text-[11px] text-muted-foreground">
                                  {mcp.description || mcp.transport}
                                </small>
                              </span>
                              <code className="hidden max-w-[130px] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:block">
                                {mcp.runtime_name || mcp.transport}
                              </code>
                              <ArrowUpRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </section>
              )}

              {detail && detail.executables.length > 0 && (
                <section className="space-y-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                    <Terminal className="size-3.5" />
                    {t('Executables')}
                  </h4>
                  <div className="flex flex-wrap gap-1.5">
                    {detail.executables.map((item) => (
                      <code
                        key={item}
                        className="rounded-md border border-border bg-muted/50 px-2 py-1 font-mono text-xs text-foreground"
                      >
                        {item}
                      </code>
                    ))}
                  </div>
                </section>
              )}

              {detail && detail.warnings.length > 0 && (
                <Alert tone="warning" title={t('Runtime notes')}>
                  <div className="space-y-1">
                    {detail.warnings.map((message, index) => (
                      <p key={`${index}:${message}`}>{message}</p>
                    ))}
                  </div>
                </Alert>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </section>
  );
}
