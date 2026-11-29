import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Check, Copy, FileJson, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '../../api/client';
import { formatTime } from '../../lib/time';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

type WorkflowTemplateSummary = {
  id: string;
  title: string;
  description?: string;
  file_name: string;
  path: string;
  size_bytes: number;
  updated_at: string;
  step_count: number;
  keywords?: string[];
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

const DEFAULT_TEMPLATE_JSON = JSON.stringify(
  {
    id: 'development.example',
    title: 'Example workflow template',
    description: 'Describe when to use this workflow and what it achieves.',
    match: {
      keywords: ['example'],
      devices: [],
      type: 'development',
    },
    completion_conditions: ['All verification checks pass.'],
    steps: [
      { id: 'inspect', title: 'Inspect current state', phase: 'prepare' },
      { id: 'verify', title: 'Verify final result', phase: 'verify' },
    ],
  },
  null,
  2,
);

function templateDisplayTitle(template?: Pick<WorkflowTemplateSummary, 'title' | 'id' | 'file_name'>, t?: TFunction): string {
  return template?.title?.trim() || template?.id || template?.file_name || (t ? t('Untitled template') : 'Untitled template');
}

function templateListMeta(template: WorkflowTemplateSummary, t: TFunction): string {
  return [
    template.id,
    t('{{count}} steps', { count: template.step_count || 0 }),
  ]
    .filter(Boolean)
    .join(' · ');
}

function parseTemplate(content: string, t: TFunction): {
  body: Record<string, unknown>;
  id: string;
  title: string;
  description: string;
  stepCount: number;
  error?: string;
} {
  try {
    const body = JSON.parse(content || '{}') as Record<string, unknown>;
    const id = text(body.id);
    const title = text(body.title);
    const description = text(body.description);
    const steps = array(body.steps);
    return {
      body,
      id,
      title,
      description,
      stepCount: steps.length,
      error: !id ? t('JSON must include id.') : undefined,
    };
  } catch (parseError) {
    return {
      body: {},
      id: '',
      title: '',
      description: '',
      stepCount: 0,
      error: parseError instanceof Error ? parseError.message : t('Failed to parse JSON'),
    };
  }
}

export default function WorkflowTemplatesPage({ refreshToken }: { refreshToken: number }) {
  const { t } = useTranslation();
  const [items, setItems] = useState<WorkflowTemplateSummary[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<WorkflowTemplateDetail | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // JSON 导入 / 覆盖保存弹窗
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('create');
  const [editorText, setEditorText] = useState('');
  const [editorError, setEditorError] = useState('');
  const [saving, setSaving] = useState(false);

  // 直接删除二次确认弹窗
  const [deleteTarget, setDeleteTarget] = useState<WorkflowTemplateSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadListRef = useRef(loadList);
  loadListRef.current = loadList;
  useEffect(() => {
    void loadListRef.current();
  }, [refreshToken]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter((item) =>
      [item.id, item.title, item.description, ...(item.keywords || [])]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(needle),
    );
  }, [items, query]);

  const parsed = useMemo(() => parseTemplate(selected?.content || '', t), [selected, t]);

  async function loadList(preferredId?: string) {
    setLoading(true);
    setError('');
    try {
      const result = await api<ListResponse>('/v1/workflow-templates');
      const nextItems = result.items || [];
      setItems(nextItems);
      const wantedId = preferredId ?? selected?.id;
      const target = nextItems.find((item) => item.id === wantedId) || nextItems[0];
      if (target) {
        await openTemplate(target);
      } else {
        setSelected(null);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t('Failed to load workflow templates'));
    } finally {
      setLoading(false);
    }
  }

  async function readTemplate(template: WorkflowTemplateSummary): Promise<WorkflowTemplateDetail> {
    const result = await api<DetailResponse>(`/v1/workflow-templates/${encodeURIComponent(template.id)}`);
    return {
      ...result.template_summary,
      content: JSON.stringify(result.template, null, 2),
      json: result.template,
    };
  }

  async function openTemplate(template: WorkflowTemplateSummary, revealOnMobile = false) {
    setError('');
    try {
      const detail = await readTemplate(template);
      setSelected(detail);
      if (revealOnMobile) setMobileDetailOpen(true);
    } catch (detailError) {
      setError(detailError instanceof Error ? detailError.message : t('Failed to load template details'));
    }
  }

  function openCreateEditor() {
    setEditorMode('create');
    setEditorText(DEFAULT_TEMPLATE_JSON);
    setEditorError('');
    setEditorOpen(true);
  }

  function openEditEditor() {
    if (!selected) return;
    setEditorMode('edit');
    setEditorText(selected.content);
    setEditorError('');
    setEditorOpen(true);
  }

  async function handleSaveTemplate() {
    const checked = parseTemplate(editorText, t);
    if (checked.error) {
      setEditorError(checked.error);
      return;
    }
    setSaving(true);
    setEditorError('');
    try {
      const result = await api<DetailResponse>('/v1/workflow-templates/publish', {
        method: 'POST',
        body: JSON.stringify({ template: checked.body }),
      });
      setEditorOpen(false);
      toast.success(t('Template saved.'));
      await loadList(result.template_summary?.id || checked.id);
    } catch (saveError) {
      setEditorError(saveError instanceof Error ? saveError.message : t('Failed to save template'));
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await api(`/v1/workflow-templates/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      });
      const removedId = deleteTarget.id;
      setDeleteTarget(null);
      if (selected?.id === removedId) {
        setSelected(null);
        setMobileDetailOpen(false);
      }
      toast.success(t('Template deleted.'));
      await loadList();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : t('Failed to delete template'));
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function copyPath() {
    if (!selected) return;
    void navigator.clipboard?.writeText(selected.path);
    toast.success(t('Template path copied.'));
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
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-baseline gap-2">
                <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  WORKFLOWS
                </span>
                <strong className="text-base font-semibold text-foreground">{filtered.length}</strong>
              </div>
              <Button type="button" size="sm" onClick={openCreateEditor}>
                <Plus className="size-3.5" />
                {t('Import JSON')}
              </Button>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('Search title or keywords')}
                aria-label={t('Search workflow templates')}
                className="h-8 pl-8 text-xs"
              />
            </div>
          </header>

          <div className="max-h-[640px] divide-y divide-border/60 overflow-y-auto p-1.5">
            {loading ? (
              <div className="space-y-2 p-2">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : filtered.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-muted-foreground">
                {t('No matching templates.')}
              </div>
            ) : (
              filtered.map((item) => {
                const isSelected = selected?.id === item.id;
                return (
                  <button
                    type="button"
                    key={item.id}
                    onClick={() => void openTemplate(item, true)}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border border-transparent px-3 py-2.5 text-left transition-colors',
                      isSelected
                        ? 'border-primary/25 bg-primary/8 text-foreground'
                        : 'hover:bg-muted/50',
                    )}
                  >
                    <strong className="truncate text-sm font-medium text-foreground">
                      {templateDisplayTitle(item, t)}
                    </strong>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {templateListMeta(item, t)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        <div className={cn('min-w-0 space-y-3', mobileDetailOpen ? 'block' : 'hidden md:block')}>
          {selected && (
            <MobileDrilldownBar
              label={t('Template details')}
              title={templateDisplayTitle(selected, t)}
              meta={selected.id}
              backLabel={t('Back to template list')}
              onBack={() => setMobileDetailOpen(false)}
            />
          )}

          {!selected ? (
            <Card className="py-10">
              <EmptyState
                icon={FileJson}
                title={t('Select template')}
                description={t('Select a template from the left to view execution steps.')}
                action={
                  <Button type="button" size="sm" onClick={openCreateEditor}>
                    <Plus className="size-3.5" />
                    {t('Import JSON')}
                  </Button>
                }
              />
            </Card>
          ) : (
            <Card className="gap-5 py-5">
              <CardHeader className="border-b border-border/70 px-5 pb-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="outline" className="font-mono">
                        {selected.id}
                      </Badge>
                    </div>
                    <CardTitle className="text-lg font-semibold">
                      {templateDisplayTitle(selected, t)}
                    </CardTitle>
                    <p className="text-sm leading-6 text-muted-foreground">
                      {parsed.description || selected.description || t('No template description.')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={openEditEditor}>
                      <Pencil className="size-3.5" />
                      {t('Edit JSON')}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => setDeleteTarget(selected)}
                    >
                      <Trash2 className="size-3.5" />
                      {t('Delete')}
                    </Button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>{t('{{count}} steps', { count: parsed.stepCount || selected.step_count || 0 })}</span>
                  <span>{formatTime(selected.updated_at)}</span>
                </div>
              </CardHeader>

              <CardContent className="space-y-5 px-5">
                {parsed.error && <Alert tone="danger">{parsed.error}</Alert>}
                <TemplateReadableBody template={selected} body={parsed.body} onCopy={copyPath} />
              </CardContent>
            </Card>
          )}
        </div>
      </section>

      <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editorMode === 'edit' ? t('Edit workflow template JSON') : t('Import workflow template JSON')}
            </DialogTitle>
            <DialogDescription>
              {t('Saving with an existing template id will overwrite the current template directly.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {editorError && <Alert tone="danger">{editorError}</Alert>}
            <Textarea
              value={editorText}
              onChange={(event) => {
                setEditorText(event.target.value);
                if (editorError) setEditorError('');
              }}
              rows={16}
              spellCheck={false}
              className="font-mono text-xs leading-5"
              aria-label={t('Workflow template JSON')}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
              {t('Cancel')}
            </Button>
            <Button type="button" onClick={() => void handleSaveTemplate()} disabled={saving}>
              {saving ? t('Saving…') : t('Save template')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !deleting) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete workflow template?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('This will permanently delete "{{title}}" ({{id}}) and its search index entry. This action cannot be undone.', {
                title: templateDisplayTitle(deleteTarget || undefined, t),
                id: deleteTarget?.id || '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={(event) => {
                event.preventDefault();
                void handleConfirmDelete();
              }}
              disabled={deleting}
            >
              {deleting ? t('Deleting…') : t('Delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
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
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="xs" onClick={onCopy}>
              <Copy className="size-3" />
              {t('Copy template path')}
            </Button>
          </div>
          <details className="rounded-lg border border-border bg-card px-3 py-2">
            <summary className="cursor-pointer font-medium text-muted-foreground select-none">
              {t('View raw runtime JSON')}
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-[11px] leading-5 text-foreground">
              {template.content}
            </pre>
          </details>
        </div>
      </details>
    </div>
  );
}

function SectionTitle({ title, meta }: { title: string; meta: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="text-sm font-semibold text-foreground">{title}</h4>
      <span className="text-xs text-muted-foreground">{meta}</span>
    </div>
  );
}

function Info({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-mono text-xs text-foreground">{value}</dd>
    </div>
  );
}

function extractSteps(body: Record<string, unknown>, t: TFunction): StepView[] {
  return array(body.steps).map((item, index) => {
    const step = record(item) || {};
    const depends = stringList(step.depends_on);
    const substitution = text(step.substitution_rule || step.substitution);
    return {
      id: text(step.id) || `step-${index + 1}`,
      title: text(step.title) || text(step.id) || `Step ${index + 1}`,
      phase: text(step.phase) || t('Unassigned phase'),
      required: step.required !== false,
      depends,
      substitution,
    };
  });
}

function groupSteps(steps: StepView[], t: TFunction): StepGroup[] {
  const groups = new Map<string, StepView[]>();
  for (const step of steps) {
    const phase = step.phase || t('Unassigned phase');
    groups.set(phase, [...(groups.get(phase) || []), step]);
  }
  return Array.from(groups.entries()).map(([phase, items]) => ({ phase, steps: items }));
}

function extractMatch(body: Record<string, unknown>, t: TFunction): MatchView[] {
  const match = record(body.match);
  if (!match) return [];
  const items: MatchView[] = [];
  const keywords = stringList(match.keywords);
  const devices = stringList(match.devices);
  const type = text(match.type);
  const taskTypes = [...stringList(match.task_types), ...(type ? [type] : [])];
  const projects = stringList(match.projects);
  const priority = text(match.priority);
  if (keywords.length > 0) items.push({ label: t('Keywords'), values: keywords });
  if (devices.length > 0) items.push({ label: t('Devices'), values: devices });
  if (taskTypes.length > 0) items.push({ label: t('Task types'), values: taskTypes });
  if (projects.length > 0) items.push({ label: t('Projects'), values: projects });
  if (priority) items.push({ label: t('Priority'), values: [priority] });
  return items;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringList(value: unknown): string[] {
  return array(value).map((item) => text(item)).filter(Boolean);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}
