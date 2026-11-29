import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ArrowLeft, Check, ChevronRight, Copy, FileJson, History, Search } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../api/client';
import { formatTime } from '../../lib/time';
import MobileDrilldownBar from '../MobileDrilldownBar';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type WorkflowStatus = 'active' | 'retired';
type DetailMode = 'current' | 'history' | 'history-detail';

type WorkflowTemplateSummary = {
  id: string;
  version: string;
  title: string;
  description?: string;
  status: WorkflowStatus;
  file_name: string;
  path: string;
  size_bytes: number;
  updated_at: string;
  step_count: number;
  keywords?: string[];
  version_count?: number;
  active_count?: number;
  retired_count?: number;
  has_conflict?: boolean;
};

type WorkflowTemplateDetail = WorkflowTemplateSummary & {
  content: string;
  json?: Record<string, unknown>;
};

type ListResponse = { ok: boolean; items: WorkflowTemplateSummary[]; count: number };
type DetailResponse = { ok: boolean; template: Record<string, unknown>; template_summary: WorkflowTemplateSummary };
type StepView = { id: string; title: string; phase: string; required: boolean; depends: string[]; substitution: string };
type StepGroup = { phase: string; steps: StepView[] };
type MatchView = { label: string; values: string[] };

function statusLabel(status: WorkflowStatus, t: TFunction): string {
  return status === 'active' ? t('Current version') : t('Historical version');
}

function templateDisplayTitle(template?: Pick<WorkflowTemplateSummary, 'title' | 'id' | 'file_name'>, t?: TFunction): string {
  return template?.title?.trim() || template?.id || template?.file_name || (t ? t('Untitled template') : 'Untitled template');
}

function templateListMeta(template: WorkflowTemplateSummary, t: TFunction): string {
  return [
    `v${template.version || '—'}`,
    t('{{count}} steps', { count: template.step_count || 0 }),
    t('{{count}} versions', { count: template.version_count ?? 1 }),
  ].join(' · ');
}

function sortTemplateVersions(items: WorkflowTemplateSummary[]): WorkflowTemplateSummary[] {
  return [...items].sort((left, right) => {
    if (left.status !== right.status) return left.status === 'active' ? -1 : 1;
    return right.version.localeCompare(left.version, undefined, { numeric: true, sensitivity: 'base' });
  });
}

function parseTemplate(content: string, t: TFunction): {
  body: Record<string, unknown>;
  id: string;
  version: string;
  title: string;
  description: string;
  stepCount: number;
  error?: string;
} {
  try {
    const body = JSON.parse(content || '{}') as Record<string, unknown>;
    const id = text(body.id);
    const version = text(body.version);
    const title = text(body.title);
    const description = text(body.description);
    const steps = array(body.steps).length;
    if (!id || !version) return { body, id, version, title, description, stepCount: steps, error: t('JSON must include id and version.') };
    return { body, id, version, title, description, stepCount: steps };
  } catch (error) {
    return {
      body: {},
      id: '',
      version: '',
      title: '',
      description: '',
      stepCount: 0,
      error: error instanceof Error ? error.message : t('Failed to parse JSON'),
    };
  }
}

export default function WorkflowTemplatesPage({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<WorkflowTemplateSummary[]>([]);
  const [query, setQuery] = useState('');
  const [selectedCurrent, setSelectedCurrent] = useState<WorkflowTemplateDetail | null>(null);
  const [selectedHistory, setSelectedHistory] = useState<WorkflowTemplateDetail | null>(null);
  const [historyVersions, setHistoryVersions] = useState<WorkflowTemplateSummary[]>([]);
  const [detailMode, setDetailMode] = useState<DetailMode>('current');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState('');

  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;
  useEffect(() => {
    void loadListRef.current();
  }, [refreshToken]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      [item.id, item.version, item.title, item.description, ...(item.keywords || [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(needle),
    );
  }, [items, query]);

  const visibleDetail = detailMode === 'history-detail' ? selectedHistory : selectedCurrent;
  const parsed = useMemo(() => parseTemplate(visibleDetail?.content || '', t), [visibleDetail, t]);

  async function loadList() {
    setLoading(true);
    setError('');
    try {
      // 默认列表接口就是“当前视图”。历史版本只在用户进入某个模板的历史页时按需读取。
      const result = await api<ListResponse>('/v1/workflow-templates');
      const nextItems = (result.items || []).filter((item) => item.status === 'active');
      setItems(nextItems);
      const target = nextItems.find((item) => item.id === selectedCurrent?.id) || nextItems[0];
      if (target) await openCurrentTemplate(target);
      else {
        setSelectedCurrent(null);
        setSelectedHistory(null);
        setHistoryVersions([]);
        setDetailMode('current');
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t('Failed to load workflow templates'));
    } finally {
      setLoading(false);
    }
  }

  async function readTemplate(template: WorkflowTemplateSummary, aggregate: WorkflowTemplateSummary = template): Promise<WorkflowTemplateDetail> {
    const result = await api<DetailResponse>(`/v1/workflow-templates/${encodeURIComponent(template.id)}/${encodeURIComponent(template.version)}`);
    return {
      ...result.template_summary,
      version_count: aggregate.version_count ?? result.template_summary.version_count,
      active_count: aggregate.active_count ?? result.template_summary.active_count,
      retired_count: aggregate.retired_count ?? result.template_summary.retired_count,
      has_conflict: aggregate.has_conflict ?? result.template_summary.has_conflict,
      content: JSON.stringify(result.template, null, 2),
      json: result.template,
    };
  }

  async function openCurrentTemplate(template: WorkflowTemplateSummary, revealOnMobile = false) {
    setError('');
    try {
      const detail = await readTemplate(template);
      setSelectedCurrent(detail);
      setSelectedHistory(null);
      setHistoryVersions([]);
      setDetailMode('current');
      if (revealOnMobile) setMobileDetailOpen(true);
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : t('Failed to load template details'));
    }
  }

  async function openHistory() {
    if (!selectedCurrent) return;
    setHistoryLoading(true);
    setError('');
    try {
      const queryValue = encodeURIComponent(selectedCurrent.id);
      const result = await api<ListResponse>(`/v1/workflow-templates?include_history=true&q=${queryValue}`);
      const versions = sortTemplateVersions((result.items || []).filter((item) => item.id === selectedCurrent.id));
      setHistoryVersions(versions);
      setSelectedHistory(null);
      setDetailMode('history');
    } catch (historyError) {
      setError(historyError instanceof Error ? historyError.message : t('Failed to load historical versions'));
    } finally {
      setHistoryLoading(false);
    }
  }

  async function openHistoryVersion(template: WorkflowTemplateSummary) {
    if (template.status === 'active') {
      setSelectedHistory(null);
      setDetailMode('current');
      return;
    }
    setError('');
    try {
      setSelectedHistory(await readTemplate(template, selectedCurrent || template));
      setDetailMode('history-detail');
    } catch (versionError) {
      setError(versionError instanceof Error ? versionError.message : t('Failed to load historical version details'));
    }
  }

  function copyPath() {
    if (!visibleDetail) return;
    void navigator.clipboard?.writeText(visibleDetail.path);
    toast.success(t('Template path copied.'));
  }

  function showCurrentDetail() {
    setSelectedHistory(null);
    setDetailMode('current');
  }

  function mobileBar() {
    if (!selectedCurrent) return null;
    if (detailMode === 'history') {
      return (
        <MobileDrilldownBar
          label={t('Historical versions')}
          title={templateDisplayTitle(selectedCurrent, t)}
          meta={t('{{count}} versions', { count: historyVersions.length })}
          backLabel={t('Back to current version')}
          onBack={showCurrentDetail}
        />
      );
    }
    if (detailMode === 'history-detail' && selectedHistory) {
      return (
        <MobileDrilldownBar
          label={t('Historical versions')}
          title={templateDisplayTitle(selectedHistory, t)}
          meta={`v${selectedHistory.version}`}
          backLabel={t('Back to historical versions')}
          onBack={() => setDetailMode('history')}
        />
      );
    }
    return (
      <MobileDrilldownBar
        label={t('Template details')}
        title={templateDisplayTitle(selectedCurrent, t)}
        meta={`v${selectedCurrent.version} · ${t('Current version')}`}
        backLabel={t('Back to template list')}
        onBack={() => setMobileDetailOpen(false)}
      />
    );
  }

  return (
    <section className="space-y-4">
      {error && <Alert tone="danger">{error}</Alert>}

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
                  WORKFLOWS
                </span>
                <strong className="text-base font-semibold text-foreground">{filtered.length}</strong>
              </div>
              <small className="text-xs text-muted-foreground">
                {t('{{count}} workflow templates', { count: items.length })}
              </small>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t('Search workflow templates')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMobileDetailOpen(false);
                }}
                placeholder={t('Search title or keywords')}
                className="pl-8"
              />
            </div>
          </header>

          <div className="divide-y divide-border/60 md:max-h-[calc(100vh-250px)] md:overflow-y-auto">
            {loading && items.length === 0 ? (
              <div className="space-y-2 p-3">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">
                {t('No matching templates.')}
              </p>
            ) : (
              filtered.map((item) => {
                const active = selectedCurrent?.id === item.id;
                return (
                  <button
                    type="button"
                    key={`${item.id}@${item.version}`}
                    onClick={() => void openCurrentTemplate(item, true)}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-1 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                      active
                        ? 'bg-primary/[0.07] dark:bg-primary/15'
                        : 'hover:bg-muted/40',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <strong className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                        {templateDisplayTitle(item, t)}
                      </strong>
                      {item.has_conflict && (
                        <Badge variant="warning" className="shrink-0">{t('Current ×{{count}}', { count: item.active_count || 2 })}</Badge>
                      )}
                    </div>
                    <small className="block truncate text-xs text-muted-foreground">
                      {templateListMeta(item, t)}
                    </small>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        <section className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
          {mobileBar()}

          {detailMode === 'history' && selectedCurrent ? (
            <WorkflowHistoryPanel
              template={selectedCurrent}
              versions={historyVersions}
              loading={historyLoading}
              onBack={showCurrentDetail}
              onOpenVersion={(version) => void openHistoryVersion(version)}
            />
          ) : visibleDetail ? (
            <Card className="gap-5 py-5">
              <CardHeader className="border-b border-border/70 px-5 pb-4">
                {detailMode === 'history-detail' && (
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs">
                    <Button type="button" variant="outline" size="xs" onClick={() => setDetailMode('history')}>
                      <ArrowLeft className="size-3.5" />
                      {t('Back to historical versions')}
                    </Button>
                    <span className="font-mono text-muted-foreground">
                      {t('Viewing v{{version}}', { version: visibleDetail.version })}
                    </span>
                  </div>
                )}

                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                      WORKFLOW
                    </span>
                    <CardTitle className="mt-1 text-lg font-semibold">
                      {templateDisplayTitle(visibleDetail, t)}
                    </CardTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                      {visibleDetail.description || parsed.description || t('No template description.')}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    <Badge variant={visibleDetail.status === 'active' ? 'info' : 'secondary'}>
                      {statusLabel(visibleDetail.status, t)}
                    </Badge>
                    {detailMode === 'current' ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => void openHistory()}>
                        <History className="size-3.5" />
                        {t('Historical versions {{count}}', { count: visibleDetail.version_count ?? 1 })}
                      </Button>
                    ) : (
                      <Button type="button" variant="outline" size="sm" onClick={showCurrentDetail}>
                        <ArrowLeft className="size-3.5" />
                        {t('Back to current version')}
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-5 px-5">
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Current version')}</dt>
                    <dd className="mt-1 font-mono text-sm font-semibold text-foreground">v{visibleDetail.version}</dd>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Execution steps')}</dt>
                    <dd className="mt-1 text-sm font-semibold text-foreground">{parsed.stepCount}</dd>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Version count')}</dt>
                    <dd className="mt-1 text-sm font-semibold text-foreground">{visibleDetail.version_count ?? 1}</dd>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
                    <dt className="text-[11px] font-medium text-muted-foreground">{t('Updated at')}</dt>
                    <dd className="mt-1 text-xs font-medium text-foreground">{formatTime(visibleDetail.updated_at)}</dd>
                  </div>
                </dl>

                {parsed.error ? (
                  <Alert tone="danger">{parsed.error}</Alert>
                ) : (
                  <TemplateReadableBody template={visibleDetail} body={parsed.body} onCopy={copyPath} />
                )}
              </CardContent>
            </Card>
          ) : (
            <Card className="py-2">
              <CardContent className="p-4">
                <EmptyState
                  icon={FileJson}
                  title={t('Select template')}
                  description={t('Select a template from the left to view execution steps.')}
                />
              </CardContent>
            </Card>
          )}
        </section>
      </section>
    </section>
  );
}

function WorkflowHistoryPanel({
  template,
  versions,
  loading,
  onBack,
  onOpenVersion,
}: {
  template: WorkflowTemplateDetail;
  versions: WorkflowTemplateSummary[];
  loading: boolean;
  onBack: () => void;
  onOpenVersion: (template: WorkflowTemplateSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <Card className="gap-5 py-5">
      <CardHeader className="border-b border-border/70 px-5 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t('Historical versions')}
            </span>
            <CardTitle className="mt-1 text-lg font-semibold">{templateDisplayTitle(template, t)}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {template.id} · {t('{{count}} versions', { count: versions.length })}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft className="size-3.5" />
            {t('Back to current version')}
          </Button>
        </div>
      </CardHeader>

      <CardContent className="px-5">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-14 w-full rounded-lg" />
            <Skeleton className="h-14 w-full rounded-lg" />
          </div>
        ) : versions.length === 0 ? (
          <EmptyState
            icon={History}
            title={t('No historical versions yet')}
            description={t('Older versions will appear here automatically when a new version is published.')}
          />
        ) : (
          <div className="divide-y divide-border/70 overflow-hidden rounded-xl border border-border">
            {versions.map((item) => (
              <button
                type="button"
                key={`${item.id}@${item.version}:${item.file_name}`}
                onClick={() => onOpenVersion(item)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 bg-card px-4 py-3 text-left transition-colors hover:bg-muted/40"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <strong className="font-mono text-sm font-semibold text-foreground">v{item.version}</strong>
                  <Badge variant={item.status === 'active' ? 'info' : 'secondary'}>
                    {statusLabel(item.status, t)}
                  </Badge>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                  <span>{t('{{count}} steps', { count: item.step_count || 0 })}</span>
                  <span className="hidden sm:inline">{formatTime(item.updated_at)}</span>
                  <ChevronRight className="size-4" />
                </div>
              </button>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TemplateReadableBody({
  template,
  body,
  onCopy,
}: {
  template: WorkflowTemplateDetail;
  body: Record<string, unknown>;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  const match = extractMatch(body, t);
  const groups = groupSteps(extractSteps(body, t), t);
  const completionConditions = stringList(body.completion_conditions);
  const verificationPolicy = record(body.verification_policy);
  const verificationRules = [
    ...stringList(verificationPolicy?.required_checks),
    ...(text(verificationPolicy?.evidence_rule) ? [text(verificationPolicy?.evidence_rule)] : []),
  ];

  return (
    <div className="space-y-5">
      {groups.length > 0 && (
        <section className="space-y-3">
          <SectionTitle title={t('Execution steps')} meta={t('{{count}} steps', { count: groups.reduce((total, group) => total + group.steps.length, 0) })} />
          <div className="space-y-3">
            {groups.map((group) => (
              <div key={group.phase} className="overflow-hidden rounded-xl border border-border bg-muted/15">
                <header className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-3.5 py-2 text-xs font-semibold text-foreground">
                  <span>{group.phase}</span>
                  <Badge variant="secondary">{group.steps.length}</Badge>
                </header>
                <div className="divide-y divide-border/60 bg-card">
                  {group.steps.map((step, index) => (
                    <div key={`${step.id}-${index}`} className="flex items-start gap-3 px-3.5 py-2.5 text-xs">
                      <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-muted font-mono text-[11px] font-semibold text-muted-foreground">
                        {index + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <strong className="block text-sm font-medium text-foreground">{step.title}</strong>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                          <span>{step.required ? t('Required') : t('Optional')}</span>
                          {step.depends.length > 0 && <span>{t('Depends on {{depends}}', { depends: step.depends.join(', ') })}</span>}
                          {step.substitution && <span>{step.substitution}</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {(completionConditions.length > 0 || verificationRules.length > 0) && (
        <section className="grid gap-3 md:grid-cols-2">
          {completionConditions.length > 0 && (
            <div className="space-y-2 rounded-xl border border-border bg-muted/15 p-4">
              <SectionTitle title={t('Completion conditions')} meta={t('{{count}} items', { count: completionConditions.length })} />
              <ul className="space-y-1.5 text-xs">
                {completionConditions.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-foreground">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="leading-5">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {verificationRules.length > 0 && (
            <div className="space-y-2 rounded-xl border border-border bg-muted/15 p-4">
              <SectionTitle title={t('Verification rules')} meta={t('{{count}} items', { count: verificationRules.length })} />
              <ul className="space-y-1.5 text-xs">
                {verificationRules.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-foreground">
                    <Check className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <span className="leading-5">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {match.length > 0 && (
        <section className="space-y-2.5">
          <SectionTitle title={t('Matching rules')} meta={t('Signals used by models to decide whether to use this template.')} />
          <div className="grid gap-3 sm:grid-cols-2">
            {match.map((item) => (
              <div key={item.label} className="rounded-lg border border-border bg-muted/20 p-3">
                <span className="block text-[11px] font-medium text-muted-foreground">{item.label}</span>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {item.values.map((value) => (
                    <Badge key={value} variant="secondary" className="font-mono text-[11px]">
                      {value}
                    </Badge>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <details className="rounded-lg border border-border bg-muted/20 px-4 py-3 text-xs">
        <summary className="cursor-pointer font-medium text-foreground select-none">
          {t('Matching and technical information')}
        </summary>
        <div className="mt-3 space-y-3 border-t border-border/70 pt-3">
          <dl className="grid gap-3 sm:grid-cols-2">
            <Info label={t('Template ID')} value={template.id} />
            <Info label={t('File name')} value={template.file_name} />
            <Info label={t('Version count')} value={String(template.version_count ?? 1)} />
            <Info label={t('Parsable')} value={template.content ? 'JSON' : t('None')} />
          </dl>
          <div>
            <Button type="button" variant="outline" size="sm" onClick={onCopy}>
              <Copy className="size-3.5" />
              {t('Copy template path')}
            </Button>
          </div>
          <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-card p-3 font-mono text-[11px] leading-relaxed text-foreground">
            {template.content}
          </pre>
        </div>
      </details>
    </div>
  );
}

function SectionTitle({ title, meta }: { title: string; meta: string }) {
  return (
    <header className="flex items-center justify-between gap-2">
      <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h4>
      <span className="text-xs text-muted-foreground">{meta}</span>
    </header>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-all font-mono text-xs text-foreground">{value}</dd>
    </div>
  );
}

function extractSteps(body: Record<string, unknown>, t: TFunction): StepView[] {
  return array(body.steps).map((item, index) => {
    const step = record(item) || {};
    return {
      id: text(step.id) || `step-${index + 1}`,
      title: text(step.title) || text(step.name) || text(step.id) || t('Step {{step}}', { step: index + 1 }),
      phase: phaseLabel(text(step.phase), t),
      required: step.required !== false,
      depends: stringList(step.depends_on),
      substitution: text(step.substitution_policy),
    };
  });
}

function groupSteps(steps: StepView[], t: TFunction): StepGroup[] {
  const groups: StepGroup[] = [];
  for (const step of steps) {
    const existing = groups.find((group) => group.phase === step.phase);
    if (existing) existing.steps.push(step);
    else groups.push({ phase: step.phase || t('Unassigned phase'), steps: [step] });
  }
  return groups;
}

function extractMatch(body: Record<string, unknown>, t: TFunction): MatchView[] {
  const match = record(body.match);
  if (!match) return [];
  const rows: Array<[string, string[]]> = [
    [t('Task types'), stringList(match.types)],
    [t('Devices'), stringList(match.devices)],
    [t('Keywords'), stringList(match.keywords)],
    [t('Projects'), stringList(match.projects)],
  ];
  return rows.filter(([, values]) => values.length > 0).map(([label, values]) => ({ label, values }));
}

function phaseLabel(value: string, t: TFunction): string {
  return value || t('Unassigned phase');
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function stringList(value: unknown): string[] {
  return array(value).map((item) => text(item).trim()).filter(Boolean);
}
