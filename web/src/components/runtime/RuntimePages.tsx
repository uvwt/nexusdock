import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  ArrowUpRight,
  Check,
  Clock3,
  FileText,
  Layers,
  ListTodo,
  Package,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api } from '../../api/client';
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
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type BadgeVariant = 'success' | 'warning' | 'destructive' | 'secondary';
type TaskStatus = 'all' | 'active' | 'completed' | 'blocked';

const runtimeTaskListLimit = 200;
const taskPollIntervalMs = 2000;
const recentTaskWindowMs = 24 * 60 * 60 * 1000;

function taskStatusLabel(status: string | undefined, t: TFunction): string {
  switch (status) {
    case 'all': return t('All');
    case 'active': return t('In progress');
    case 'completed': return t('Completed');
    case 'blocked': return t('Blocked');
    default: return status || t('Unknown');
  }
}

type TaskStep = { id: string; title: string; status: string };
type OpsTask = {
  id: string;
  title: string;
  goal: string;
  status: string;
  summary?: string;
  blocker?: string;
  current_step?: TaskStep;
  completed_step_count: number;
  step_count: number;
  updated_at: string;
  file_name: string;
};
type OpsTaskDetail = OpsTask & { steps?: unknown[] };
type OpsSkill = {
  id: string;
  title: string;
  source: string;
  path: string;
  description: string;
  file_count: number;
  status: string;
  skill_ref: string;
  source_type: string;
  plugin_name?: string;
  content_digest: string;
};
type OpsSkillFile = { path: string; kind: string; size_bytes: number; updated_at: string };
type OpsSkillDetail = OpsSkill & { files?: OpsSkillFile[]; runtime_state?: Record<string, unknown> };
type TaskCounts = { active: number; blocked: number; completed: number };
type TaskListResponse = { ok: boolean; items: OpsTask[]; count: number; total: number; root?: string; source?: string };
type TaskDetailResponse = { ok: boolean; task: OpsTaskDetail; source?: string };
type DeleteTaskResponse = { ok: boolean; task_id: string; deleted_task?: OpsTask; source?: string };
type SkillsResponse = { ok: boolean; items: OpsSkill[]; count: number; root?: string; source?: string };
type SkillDetailResponse = { ok: boolean; skill: OpsSkillDetail; source?: string };
type SkillFileContent = OpsSkillFile & { content: string; truncated: boolean };
type SkillFileResponse = { ok: boolean; file?: SkillFileContent };

const emptyTasks: TaskListResponse = { ok: false, items: [], count: 0, total: 0, root: '' };

function formatBytes(value?: number): string {
  if (value === undefined) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function apiMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return `${error.code || error.status}: ${error.message}`;
  return error instanceof Error ? error.message : fallback;
}

function badgeForTask(task: Pick<OpsTask, 'status'>): BadgeVariant {
  if (task.status === 'completed') return 'success';
  if (task.status === 'blocked') return 'destructive';
  if (task.status === 'active') return 'warning';
  return 'secondary';
}

function countTasks(tasks: OpsTask[]): TaskCounts {
  return {
    active: tasks.filter((item) => item.status === 'active').length,
    blocked: tasks.filter((item) => item.status === 'blocked').length,
    completed: tasks.filter((item) => item.status === 'completed').length,
  };
}

function taskUpdatedRecently(task: Pick<OpsTask, 'updated_at'>, now = Date.now()): boolean {
  const updatedAt = Date.parse(task.updated_at);
  return Number.isFinite(updatedAt) && updatedAt >= now - recentTaskWindowMs;
}

function taskDisplayTitle(task: Pick<OpsTask, 'title' | 'goal' | 'id'> | undefined, fallback: string): string {
  const title = task?.title?.trim();
  if (title) return title;
  const goal = task?.goal?.trim();
  if (goal) return goal.split(/[。.!?！？\n]/)[0] || goal;
  return task?.id || fallback;
}

type TaskProgressState = { completed: number; total: number; percent: number; determinate: boolean; label: string };

function taskProgress(task: Pick<OpsTask, 'status' | 'completed_step_count' | 'step_count'>, t: TFunction): TaskProgressState {
  const total = Math.max(0, Number(task.step_count) || 0);
  if (total === 0) {
    return {
      completed: 0,
      total: 0,
      percent: 0,
      determinate: false,
      label: task.status === 'completed' ? t('Completed') : t('Unsegmented steps'),
    };
  }
  const reported = Math.max(0, Number(task.completed_step_count) || 0);
  const completed = task.status === 'completed' ? total : Math.min(reported, total);
  return {
    completed,
    total,
    percent: Math.round((completed / total) * 100),
    determinate: true,
    label: `${completed} / ${total}`,
  };
}

function taskCurrentText(task: OpsTask, t: TFunction): string {
  if (task.status === 'blocked' && task.blocker) return t('Blocked: {{blocker}}', { blocker: task.blocker });
  if (task.current_step?.title) return t('Current: {{step}}', { step: task.current_step.title });
  if (task.summary) return task.summary;
  if (task.status === 'completed') return t('Task completed');
  return task.step_count > 0 ? t('Waiting for next step') : t('No execution steps split');
}

function badgeForStatus(status?: string): BadgeVariant {
  if (!status) return 'secondary';
  if (['ok', 'healthy', 'available', 'installed', 'active', 'success', 'completed'].includes(status)) return 'success';
  if (['failed', 'blocked', 'offline', 'unknown'].includes(status)) return 'destructive';
  if (['pending', 'draft', 'running', 'degraded'].includes(status)) return 'warning';
  return 'secondary';
}

type ReloadOptions = { silent?: boolean };

function useOpsResource<T>(path: string, fallback: T, refreshToken: number, fallbackError: string) {
  const fallbackRef = useRef(fallback);
  const silentReloadRef = useRef(false);
  fallbackRef.current = fallback;
  const [localToken, setLocalToken] = useState(0);
  const [state, setState] = useState<{ data: T; loading: boolean; error?: string }>({ data: fallback, loading: true });
  useEffect(() => {
    const silent = silentReloadRef.current;
    silentReloadRef.current = false;
    let cancelled = false;
    if (!silent) setState((current) => ({ ...current, loading: true, error: undefined }));
    api<T>(path)
      .then((data) => { if (!cancelled) setState({ data, loading: false }); })
      .catch((error) => {
        if (!cancelled) setState((current) => ({ data: current.data, loading: false, error: apiMessage(error, fallbackError) }));
      });
    return () => { cancelled = true; };
  }, [path, refreshToken, localToken, fallbackError]);
  const reload = useCallback((options: ReloadOptions = {}) => {
    silentReloadRef.current = Boolean(options.silent);
    setLocalToken((value) => value + 1);
  }, []);
  return { ...state, reload };
}

function useOptionalOpsResource<T>(path: string, fallback: T, refreshToken: number, fallbackError: string) {
  const fallbackRef = useRef(fallback);
  const silentReloadRef = useRef(false);
  fallbackRef.current = fallback;
  const [localToken, setLocalToken] = useState(0);
  const [state, setState] = useState<{ data: T; loading: boolean; error?: string }>({ data: fallback, loading: false });
  useEffect(() => {
    if (!path) {
      silentReloadRef.current = false;
      setState({ data: fallbackRef.current, loading: false });
      return undefined;
    }
    const silent = silentReloadRef.current;
    silentReloadRef.current = false;
    let cancelled = false;
    if (!silent) setState((current) => ({ ...current, loading: true, error: undefined }));
    api<T>(path)
      .then((data) => { if (!cancelled) setState({ data, loading: false }); })
      .catch((error) => {
        if (!cancelled) setState((current) => ({ data: current.data, loading: false, error: apiMessage(error, fallbackError) }));
      });
    return () => { cancelled = true; };
  }, [path, refreshToken, localToken, fallbackError]);
  const reload = useCallback((options: ReloadOptions = {}) => {
    silentReloadRef.current = Boolean(options.silent);
    setLocalToken((value) => value + 1);
  }, []);
  return { ...state, reload };
}

export function TaskCenterPage({ nodeID, refreshToken }: { nodeID: string; refreshToken: number }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<TaskStatus>('active');
  const [query, setQuery] = useState('');
  const [recentOnly, setRecentOnly] = useState(true);
  const [selectedId, setSelectedId] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<OpsTask | null>(null);
  const [deletingId, setDeletingId] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const runtimeBase = `/v1/runtime/nodes/${encodeURIComponent(nodeID)}`;
  const path = `${runtimeBase}/tasks?status=${status}&limit=${runtimeTaskListLimit}${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`;
  const resource = useOpsResource<TaskListResponse>(path, emptyTasks, refreshToken, t('Request failed'));
  const allResource = useOpsResource<TaskListResponse>(`${runtimeBase}/tasks?status=all&limit=${runtimeTaskListLimit}`, emptyTasks, refreshToken, t('Request failed'));
  const tasks = recentOnly ? resource.data.items.filter((task) => taskUpdatedRecently(task)) : resource.data.items;
  const recentTasks = useMemo(() => allResource.data.items.filter((task) => taskUpdatedRecently(task)), [allResource.data.items]);
  const selected = tasks.find((item) => item.id === selectedId) || tasks[0];
  const detail = useOptionalOpsResource<TaskDetailResponse>(
    selected?.file_name ? `${runtimeBase}/tasks/${encodeURIComponent(selected.file_name)}` : '',
    { ok: false, task: selected as OpsTaskDetail },
    refreshToken,
    t('Request failed'),
  );
  const totalStats = useMemo(() => countTasks(allResource.data.items), [allResource.data.items]);
  const recentStats = useMemo(() => countTasks(recentTasks), [recentTasks]);
  const totalCount = allResource.data.total || allResource.data.count || resource.data.total || tasks.length;
  const statusCounts: Record<TaskStatus, number> = recentOnly
    ? { ...recentStats, all: recentTasks.length }
    : { ...totalStats, all: totalCount };

  const reloadTasks = useCallback((options: ReloadOptions = {}) => {
    resource.reload(options);
    allResource.reload(options);
    detail.reload(options);
  }, [allResource.reload, detail.reload, resource.reload]);

  useEffect(() => {
    const refreshVisibleTasks = () => {
      if (document.visibilityState === 'visible') reloadTasks({ silent: true });
    };
    const timer = window.setInterval(refreshVisibleTasks, taskPollIntervalMs);
    document.addEventListener('visibilitychange', refreshVisibleTasks);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshVisibleTasks);
    };
  }, [reloadTasks]);

  async function confirmDelete() {
    if (!pendingDelete || deletingId) return;
    const task = pendingDelete;
    setDeletingId(task.id);
    setDeleteError('');
    try {
      await api<DeleteTaskResponse>(`${runtimeBase}/tasks/${encodeURIComponent(task.id)}`, { method: 'DELETE' });
      setPendingDelete(null);
      setSelectedId('');
      setMobileDetailOpen(false);
      toast.success(t('Task “{{title}}” has been deleted.', { title: taskDisplayTitle(task, t('Untitled task')) }));
      reloadTasks();
    } catch (error) {
      setDeleteError(apiMessage(error, t('Request failed')));
    } finally {
      setDeletingId('');
    }
  }

  return (
    <OpsShell error={resource.error || allResource.error}>
      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-border bg-card p-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted p-1">
          {(['all', 'active', 'blocked', 'completed'] as TaskStatus[]).map((item) => {
            const active = status === item;
            return (
              <button
                type="button"
                key={item}
                aria-pressed={active}
                onClick={() => {
                  setStatus(item);
                  setMobileDetailOpen(false);
                }}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                  active
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{taskStatusLabel(item, t)}</span>
                <em className="rounded bg-muted-foreground/15 px-1.5 py-0.5 text-[10px] font-semibold not-italic">
                  {statusCounts[item]}
                </em>
              </button>
            );
          })}
        </div>

        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t('Search tasks')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('Search tasks or current step')}
            className="pl-8"
          />
        </div>

        <Button
          type="button"
          variant={recentOnly ? 'default' : 'outline'}
          size="sm"
          aria-pressed={recentOnly}
          onClick={() => {
            setRecentOnly((current) => !current);
            setMobileDetailOpen(false);
          }}
        >
          <Clock3 className="size-3.5" />
          {t('Recent 24 hours')}
        </Button>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />
            {t('Auto refresh')}
          </span>
          <span>{t('Showing {{count}} items', { count: tasks.length })}</span>
        </div>
      </div>

      <section className="grid items-start gap-4 md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[340px_minmax(0,1fr)]">
        <Card
          className={cn(
            'gap-0 overflow-hidden py-0',
            mobileDetailOpen ? 'hidden md:flex' : 'flex',
          )}
        >
          <div className="divide-y divide-border/60 md:max-h-[calc(100vh-260px)] md:overflow-y-auto">
            {resource.loading && tasks.length === 0 ? (
              <div className="space-y-2 p-3">
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
              </div>
            ) : tasks.length === 0 ? (
              <p className="px-4 py-10 text-center text-xs text-muted-foreground">
                {recentOnly ? t('No matching tasks in the last 24 hours.') : t('No matching tasks.')}
              </p>
            ) : (
              tasks.map((task) => {
                const isSelected = selected?.id === task.id;
                return (
                  <button
                    type="button"
                    key={task.id}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedId(task.id);
                      setMobileDetailOpen(true);
                    }}
                    className={cn(
                      'flex w-full cursor-pointer flex-col gap-2 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                      isSelected
                        ? 'bg-primary/[0.07] dark:bg-primary/15'
                        : 'hover:bg-muted/40',
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <strong className="line-clamp-2 min-w-0 flex-1 text-sm font-medium text-foreground">
                        {taskDisplayTitle(task, t('Untitled task'))}
                      </strong>
                      <Badge variant={badgeForTask(task)} className="shrink-0">
                        {taskStatusLabel(task.status, t)}
                      </Badge>
                    </span>
                    <TaskProgress task={task} compact />
                    <small className="truncate text-xs text-muted-foreground">
                      {taskCurrentText(task, t)}
                    </small>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        <div className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
          {selected && (
            <MobileDrilldownBar
              label={t('Task details')}
              title={taskDisplayTitle(selected, t('Untitled task'))}
              meta={taskStatusLabel(selected.status, t)}
              backLabel={t('Back to task list')}
              onBack={() => setMobileDetailOpen(false)}
            />
          )}
          <TaskDetail
            task={selected}
            detail={detail.data.task}
            loading={detail.loading}
            error={detail.error}
            deleting={deletingId === selected?.id}
            onDelete={(task) => {
              setDeleteError('');
              setPendingDelete(task);
            }}
          />
        </div>
      </section>

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => !open && !deletingId && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('Delete task')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('Task records and steps will be permanently deleted. This action cannot be undone.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingDelete && (
            <div className="space-y-3">
              <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs">
                <strong className="block text-sm font-semibold text-foreground">
                  {taskDisplayTitle(pendingDelete, t('Untitled task'))}
                </strong>
                <span className="mt-1 block text-muted-foreground">
                  {taskStatusLabel(pendingDelete.status, t)} · {formatTime(pendingDelete.updated_at)}
                </span>
              </div>
              {deleteError && <Alert tone="danger">{deleteError}</Alert>}
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingId)}>{t('Cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              disabled={Boolean(deletingId)}
              onClick={(event) => {
                event.preventDefault();
                void confirmDelete();
              }}
            >
              {deletingId ? t('Deleting…') : t('Confirm delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </OpsShell>
  );
}

const emptySkills: SkillsResponse = { ok: false, items: [], count: 0, root: '' };

export function SkillsPage({ nodeID, refreshToken }: { nodeID: string; refreshToken: number }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(() => Boolean(pluginSkillTargetFromHash()));
  const runtimeBase = `/v1/runtime/nodes/${encodeURIComponent(nodeID)}`;
  const resource = useOpsResource<SkillsResponse>(`${runtimeBase}/skills`, emptySkills, refreshToken, t('Request failed'));
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return resource.data.items;
    return resource.data.items.filter((item) =>
      `${item.id} ${item.title} ${item.description} ${item.source_type} ${item.plugin_name || ''}`
        .toLowerCase()
        .includes(needle),
    );
  }, [query, resource.data.items]);

  // 从 Plugin 详情点选 Skill（#skills/plugin/<plugin>/<skill>）时预选中对应组件。
  useEffect(() => {
    const target = pluginSkillTargetFromHash();
    if (!target || resource.data.items.length === 0) return;
    const match = resource.data.items.find(
      (item) => item.source_type === 'plugin' && item.plugin_name === target.pluginName && item.id === target.skillName,
    );
    if (match) {
      setSelectedKey(skillSelectionKey(match));
      setMobileDetailOpen(true);
    }
  }, [resource.data.items]);

  const selected = filtered.find((item) => skillSelectionKey(item) === selectedKey) || filtered[0];
  const detailURL = selected
    ? withSkillRef(`${runtimeBase}/skills/${encodeURIComponent(selected.source)}/${encodeURIComponent(selected.id)}`, selected.skill_ref)
    : '';
  const detail = useOptionalOpsResource<SkillDetailResponse>(detailURL, { ok: false, skill: selected as OpsSkillDetail }, refreshToken, t('Request failed'));

  return (
    <OpsShell error={resource.error}>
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
                  SKILLS
                </span>
                <strong className="text-base font-semibold text-foreground">{filtered.length}</strong>
              </div>
              <small className="text-xs text-muted-foreground">
                {t('Total {{count}}', { count: resource.data.count })}
              </small>
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t('Search Skill')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMobileDetailOpen(false);
                }}
                placeholder={t('Search name or description')}
                className="pl-8"
              />
            </div>
          </header>

          <div className="md:max-h-[calc(100vh-260px)] md:overflow-y-auto">
            {resource.loading && resource.data.items.length === 0 ? (
              <div className="space-y-2 p-3">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : filtered.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">{t('No matching skills.')}</p>
            ) : (
              groupSkills(filtered).map((group) => (
                <section
                  key={group.key}
                  aria-label={group.pluginName ? t('Plugin {{name}}', { name: group.pluginName }) : t('Standalone Skills')}
                  className="border-b border-border/70 last:border-b-0"
                >
                  <header className="flex items-center gap-1.5 bg-muted/35 px-3.5 py-2 text-[11px] font-medium text-muted-foreground">
                    <span className="inline-flex min-w-0 items-center gap-1.5 truncate font-semibold text-foreground/80">
                      {group.pluginName ? (
                        <Package className="size-3.5 shrink-0" />
                      ) : (
                        <Layers className="size-3.5 shrink-0" />
                      )}
                      <span className="truncate">{group.pluginName || t('Standalone Skills')}</span>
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
                    {group.items.map((skill) => {
                      const key = skillSelectionKey(skill);
                      const isSelected = Boolean(selected && skillSelectionKey(selected) === key);
                      return (
                        <button
                          type="button"
                          key={key}
                          aria-pressed={isSelected}
                          onClick={() => {
                            setSelectedKey(key);
                            setMobileDetailOpen(true);
                          }}
                          className={cn(
                            'flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                            isSelected
                              ? 'bg-primary/[0.07] dark:bg-primary/15'
                              : 'hover:bg-muted/40',
                          )}
                        >
                          <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                            <Layers className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <strong className="block truncate text-sm font-medium text-foreground">
                              {skill.title || skill.id}
                            </strong>
                            <small className="block truncate text-xs text-muted-foreground">
                              {skillSourceDisplayLabel(skill, t)} · {skill.file_count > 0 ? t('{{count}} files', { count: skill.file_count }) : t('Files loaded on demand')}
                            </small>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))
            )}
          </div>
        </Card>

        <div className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
          {selected && (
            <MobileDrilldownBar
              label="Skill"
              title={selected.title || selected.id}
              meta={skillSourceDisplayLabel(selected, t)}
              backLabel={t('Back to skill list')}
              onBack={() => setMobileDetailOpen(false)}
            />
          )}
          <SkillDetail
            nodeID={nodeID}
            skill={selected}
            detail={detail.data.skill}
            loading={detail.loading}
            error={detail.error}
            refreshToken={refreshToken}
          />
        </div>
      </section>
    </OpsShell>
  );
}

function TaskDetail({
  task,
  detail,
  loading,
  error,
  deleting,
  onDelete,
}: {
  task?: OpsTask;
  detail?: OpsTaskDetail;
  loading: boolean;
  error?: string;
  deleting: boolean;
  onDelete: (task: OpsTask) => void;
}) {
  const { t } = useTranslation();
  if (!task) {
    return (
      <Card className="py-2">
        <CardContent className="p-4">
          <EmptyState icon={ListTodo} title={t('Please select a task.')} />
        </CardContent>
      </Card>
    );
  }
  const full = detail?.id ? detail : task;
  const steps = taskSteps(detail?.steps, t);
  const currentStep = full.current_step
    || steps.find((step) => step.status === 'in_progress')
    || steps.find((step) => step.status === 'pending');
  const currentTitle = currentStep?.title
    || (full.status === 'completed' ? t('Task completed') : full.status === 'blocked' ? t('Task blocked') : t('Waiting for next step'));

  return (
    <Card className="gap-5 py-5">
      <CardHeader className="border-b border-border/70 px-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t('Task')}
            </span>
            <CardTitle className="mt-1 text-lg font-semibold">
              {taskDisplayTitle(full, t('Untitled task'))}
            </CardTitle>
            {full.goal && <p className="mt-1 text-sm text-muted-foreground">{full.goal}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={badgeForTask(full)}>{taskStatusLabel(full.status, t)}</Badge>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              title={t('Delete task')}
              aria-label={t('Delete task {{title}}', { title: taskDisplayTitle(full, t('Untitled task')) })}
              aria-busy={deleting}
              onClick={() => onDelete(full)}
              disabled={deleting}
              className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 px-5">
        {loading && !detail?.id && <Skeleton className="h-14 w-full rounded-lg" />}
        {error && <Alert tone="danger">{error}</Alert>}
        {full.blocker && (
          <Alert tone="danger">
            <div className="flex items-center gap-2">
              <ShieldAlert className="size-4 shrink-0" />
              <span>{full.blocker}</span>
            </div>
          </Alert>
        )}

        <section
          aria-label={t('Current progress')}
          className="space-y-1.5 rounded-lg border border-border bg-muted/25 px-4 py-3"
        >
          <span className="block text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
            {full.status === 'completed' ? t('Result') : full.status === 'blocked' ? t('Current status') : t('Current step')}
          </span>
          <strong className="block text-sm font-semibold text-foreground">{currentTitle}</strong>
          {full.summary && full.summary !== currentTitle && (
            <p className="text-xs leading-5 text-muted-foreground">{full.summary}</p>
          )}
          <div className="pt-1">
            <TaskProgress task={full} />
          </div>
        </section>

        <TaskStepList steps={steps} status={full.status} />

        <footer className="border-t border-border/60 pt-3 text-xs text-muted-foreground">
          {t('Updated at {{time}}', { time: formatTime(full.updated_at) })}
        </footer>
      </CardContent>
    </Card>
  );
}

function SkillDetail({
  nodeID,
  skill,
  detail,
  loading,
  error,
  refreshToken,
}: {
  nodeID: string;
  skill?: OpsSkill;
  detail?: OpsSkillDetail;
  loading: boolean;
  error?: string;
  refreshToken: number;
}) {
  const { t } = useTranslation();
  if (!skill) {
    return (
      <Card className="py-2">
        <CardContent className="p-4">
          <EmptyState icon={Layers} title={t('Please select a Skill.')} />
        </CardContent>
      </Card>
    );
  }
  return <SkillDetailContent nodeID={nodeID} skill={skill} detail={detail} loading={loading} error={error} refreshToken={refreshToken} />;
}

function SkillDetailContent({
  nodeID,
  skill,
  detail,
  loading,
  error,
  refreshToken,
}: {
  nodeID: string;
  skill: OpsSkill;
  detail?: OpsSkillDetail;
  loading: boolean;
  error?: string;
  refreshToken: number;
}) {
  const { t } = useTranslation();
  const [selectedPath, setSelectedPath] = useState('');
  const full = detail?.id ? detail : skill;
  const files = detail?.files || [];
  const preferredPath = files.find((file) => file.path.toLowerCase() === 'skill.md')?.path || files[0]?.path || '';
  const activePath = files.some((file) => file.path === selectedPath) ? selectedPath : preferredPath;
  const fileURL = activePath
    ? withSkillRef(`/v1/runtime/nodes/${encodeURIComponent(nodeID)}/skills/${encodeURIComponent(full.source)}/${encodeURIComponent(full.id)}/files/${encodePathSegments(activePath)}`, full.skill_ref)
    : '';
  const preview = useOptionalOpsResource<SkillFileResponse>(fileURL, { ok: false }, refreshToken, t('Request failed'));
  const raw = detail?.runtime_state;

  return (
    <Card className="gap-5 py-5">
      <CardHeader className="border-b border-border/70 px-5 pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <span className="block text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              SKILL
            </span>
            <CardTitle className="mt-1 text-lg font-semibold">{full.title || full.id}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {full.description || t('No description provided.')}
            </p>
          </div>
          <Badge variant={badgeForStatus(full.status)} className="shrink-0">
            {t('Current content')}
          </Badge>
        </div>
      </CardHeader>

      <CardContent className="space-y-5 px-5">
        {loading && !detail?.files && <Skeleton className="h-14 w-full rounded-lg" />}
        {error && <Alert tone="danger">{error}</Alert>}

        <dl aria-label={t('Skill summary')} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Info label={t('Source type')} value={skillSourceLabel(full.source_type, t)} />
          {full.plugin_name && (
            <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Plugin')}</dt>
              <dd className="mt-1 truncate text-xs font-semibold">
                <a
                  href={`#plugins/${encodeURIComponent(full.plugin_name)}`}
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {full.plugin_name}
                  <ArrowUpRight className="size-3" />
                </a>
              </dd>
            </div>
          )}
          <Info label={t('Files')} value={String(files.length)} />
          <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
            <dt className="text-[11px] font-medium text-muted-foreground">{t('Content digest')}</dt>
            <dd title={full.content_digest} className="mt-1 truncate font-mono text-xs font-semibold text-foreground">
              {shortDigest(full.content_digest)}
            </dd>
          </div>
        </dl>

        <section className="grid overflow-hidden rounded-xl border border-border bg-card lg:grid-cols-[220px_minmax(0,1fr)]">
          <aside className="border-b border-border/70 bg-muted/20 lg:border-r lg:border-b-0">
            <header className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2.5">
              <strong className="text-xs font-semibold text-foreground">{t('Files')}</strong>
              <small className="text-[11px] text-muted-foreground">{t('{{count}} items', { count: files.length })}</small>
            </header>
            {files.length === 0 ? (
              <p className="px-3.5 py-6 text-center text-xs text-muted-foreground">
                {t('No files to display in current package.')}
              </p>
            ) : (
              <>
                <div className="flex gap-1.5 overflow-x-auto p-2 lg:hidden" role="tablist" aria-label={t('Select file')}>
                  {files.map((file) => {
                    const active = activePath === file.path;
                    return (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        key={file.path}
                        onClick={() => setSelectedPath(file.path)}
                        className={cn(
                          'shrink-0 cursor-pointer rounded-md border px-2.5 py-1.5 font-mono text-xs transition-colors',
                          active
                            ? 'border-primary/40 bg-primary/10 font-medium text-foreground'
                            : 'border-border bg-card text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {file.path}
                      </button>
                    );
                  })}
                </div>
                <div className="hidden max-h-[380px] divide-y divide-border/50 overflow-y-auto lg:block">
                  {files.map((file) => {
                    const active = activePath === file.path;
                    return (
                      <button
                        type="button"
                        key={file.path}
                        onClick={() => setSelectedPath(file.path)}
                        className={cn(
                          'flex w-full cursor-pointer items-start gap-2 px-3 py-2.5 text-left transition-colors',
                          active
                            ? 'bg-primary/[0.08] text-foreground dark:bg-primary/15'
                            : 'text-muted-foreground hover:bg-muted/40 hover:text-foreground',
                        )}
                      >
                        <FileText className="mt-0.5 size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1">
                          <strong className="block truncate font-mono text-xs font-medium text-foreground">
                            {file.path}
                          </strong>
                          <small className="block text-[11px] text-muted-foreground">
                            {fileKindLabel(file.kind, t)} · {formatBytes(file.size_bytes)}
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </aside>

          <div className="min-w-0">
            {!activePath ? (
              <p className="px-4 py-12 text-center text-xs text-muted-foreground">
                {t('Select a file to view its content here.')}
              </p>
            ) : preview.loading ? (
              <div className="space-y-2 p-4">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-44 w-full rounded-lg" />
              </div>
            ) : preview.error ? (
              <div className="p-4">
                <Alert tone="danger">{preview.error}</Alert>
              </div>
            ) : preview.data.file ? (
              <>
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-4 py-2.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <strong className="truncate font-mono font-semibold text-foreground">
                      {preview.data.file.path}
                    </strong>
                    <span className="shrink-0 text-muted-foreground">
                      {fileKindLabel(preview.data.file.kind, t)} · {formatBytes(preview.data.file.size_bytes)}
                    </span>
                  </div>
                  {preview.data.file.truncated && (
                    <Badge variant="warning">{t('Only first 256 KiB shown')}</Badge>
                  )}
                </header>
                <pre className="max-h-[420px] overflow-auto bg-muted/15 p-4 font-mono text-xs leading-relaxed text-foreground">
                  {preview.data.file.content}
                </pre>
              </>
            ) : (
              <p className="px-4 py-12 text-center text-xs text-muted-foreground">
                {t('File content unavailable.')}
              </p>
            )}
          </div>
        </section>

        <details className="rounded-lg border border-border bg-muted/20 px-4 py-3 text-xs">
          <summary className="cursor-pointer font-medium text-foreground select-none">
            {t('Current content and technical information')}
          </summary>
          <div className="mt-3 space-y-3 border-t border-border/70 pt-3">
            <dl className="grid gap-3 sm:grid-cols-2">
              <Info label="ID" value={full.id} />
              <Info label={t('Skill reference')} value={full.skill_ref} />
              <Info label={t('Source type')} value={skillSourceLabel(full.source_type, t)} />
              {full.plugin_name && <Info label={t('Plugin')} value={full.plugin_name} />}
              <Info label={t('Content digest')} value={full.content_digest} />
            </dl>
            {raw && <RawJsonPanel title={t('Runtime raw response')} value={raw} />}
          </div>
        </details>
      </CardContent>
    </Card>
  );
}

function pluginSkillTargetFromHash(): { pluginName: string; skillName: string } | null {
  const [section, source, pluginName, skillName] = window.location.hash.replace(/^#\/?/, '').split('/');
  if (section !== 'skills' || source !== 'plugin' || !pluginName || !skillName) return null;
  try {
    return { pluginName: decodeURIComponent(pluginName), skillName: decodeURIComponent(skillName) };
  } catch {
    return null;
  }
}

function skillSelectionKey(skill: OpsSkill): string {
  return skill.skill_ref || `${skill.source}:${skill.id}`;
}
type SkillGroup = { key: string; pluginName?: string; items: OpsSkill[] };

// 独立 Skill（managed/shared/workspace）始终排在最前，插件 Skill 按 plugin_name 字母序分组；
// 分组只影响展示，选择与详情读取仍以 skill_ref 作为唯一身份。
function groupSkills(skills: OpsSkill[]): SkillGroup[] {
  const standalone: OpsSkill[] = [];
  const byPlugin = new Map<string, OpsSkill[]>();
  for (const skill of skills) {
    if (skill.source_type === 'plugin' && skill.plugin_name) {
      const bucket = byPlugin.get(skill.plugin_name);
      if (bucket) bucket.push(skill);
      else byPlugin.set(skill.plugin_name, [skill]);
    } else {
      standalone.push(skill);
    }
  }
  const groups: SkillGroup[] = standalone.length > 0 ? [{ key: 'standalone', items: standalone }] : [];
  for (const name of [...byPlugin.keys()].sort((a, b) => a.localeCompare(b))) {
    groups.push({ key: `plugin:${name}`, pluginName: name, items: byPlugin.get(name) ?? [] });
  }
  return groups;
}

function withSkillRef(url: string, skillRef: string | undefined): string {
  if (!skillRef) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}skill_ref=${encodeURIComponent(skillRef)}`;
}

function encodePathSegments(value: string): string {
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function fileKindLabel(kind: string, t: TFunction): string {
  if (kind === 'doc') return t('Document');
  if (kind === 'code') return t('Code');
  if (kind === 'config') return t('Config');
  if (kind === 'manifest') return t('Manifest');
  return t('File');
}

function taskSteps(values: unknown[] | undefined, t: TFunction): TaskStep[] {
  if (!Array.isArray(values)) return [];
  return values.flatMap((value, index) => {
    const record = asRecord(value);
    if (!record) return [];
    const title = pickText(record, ['title', 'name', 'text']) || t('Step {{step}}', { step: index + 1 });
    return [{ id: pickText(record, ['id']) || `step-${index + 1}`, title, status: pickText(record, ['status']) || 'pending' }];
  });
}

function TaskProgress({ task, compact = false }: { task: OpsTask; compact?: boolean }) {
  const { t } = useTranslation();
  const progress = taskProgress(task, t);
  const progressText = progress.determinate ? `${progress.label} · ${progress.percent}%` : progress.label;
  const barColor = task.status === 'completed'
    ? 'bg-emerald-500'
    : task.status === 'blocked'
      ? 'bg-destructive'
      : task.status === 'active'
        ? 'bg-amber-500'
        : 'bg-muted-foreground/40';

  return (
    <div className={cn('space-y-1', compact && 'flex items-center gap-2 space-y-0')}>
      {!compact && (
        <div className="flex items-center justify-between text-xs">
          <strong className="font-medium text-foreground">{t('Progress')}</strong>
          <span className="font-mono text-muted-foreground">{progressText}</span>
        </div>
      )}
      <div
        role="progressbar"
        aria-label={t('Task progress')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress.determinate ? progress.percent : undefined}
        aria-valuetext={progressText}
        className={cn(
          'h-1.5 overflow-hidden rounded-full bg-muted',
          compact ? 'min-w-0 flex-1' : 'w-full',
        )}
      >
        <div
          style={{ width: `${progress.determinate ? progress.percent : task.status === 'completed' ? 100 : 18}%` }}
          className={cn('h-full rounded-full transition-all', barColor)}
        />
      </div>
      {compact && (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{progressText}</span>
      )}
    </div>
  );
}

function taskStepStatusLabel(status: string, t: TFunction): string {
  if (status === 'completed') return t('Completed');
  if (status === 'in_progress') return t('In progress');
  return t('Pending');
}

function TaskStepList({ steps, status }: { steps: TaskStep[]; status: string }) {
  const { t } = useTranslation();
  return (
    <section className="space-y-2.5">
      <header className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {t('Steps')}
        </h4>
        <Badge variant="secondary">{t('{{count}} items', { count: steps.length })}</Badge>
      </header>
      {steps.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
          {t('This task has no segmented steps; only task status can be displayed.')}
        </p>
      ) : (
        <div className="space-y-1.5">
          {steps.map((step) => {
            const stepStatus = status === 'completed' ? 'completed' : step.status;
            return (
              <div
                key={step.id}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs',
                  stepStatus === 'in_progress'
                    ? 'border-amber-500/40 bg-amber-500/[0.06]'
                    : 'border-border/80 bg-card',
                )}
              >
                <span
                  role="img"
                  aria-label={taskStepStatusLabel(stepStatus, t)}
                  className={cn(
                    'grid size-5 shrink-0 place-items-center rounded-full border',
                    stepStatus === 'completed'
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : stepStatus === 'in_progress'
                        ? 'border-amber-500/50 bg-amber-500/15'
                        : 'border-border bg-muted',
                  )}
                >
                  {stepStatus === 'completed' ? (
                    <Check size={12} strokeWidth={3} />
                  ) : stepStatus === 'in_progress' ? (
                    <span className="size-2 rounded-full bg-amber-500" />
                  ) : null}
                </span>
                <strong className={cn('font-medium', stepStatus === 'completed' ? 'text-muted-foreground' : 'text-foreground')}>
                  {step.title}
                </strong>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function pickText(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  }
  return '';
}

function skillSourceLabel(sourceType: string | undefined, t: TFunction): string {
  if (sourceType === 'managed') return t('AgentDock Skills');
  if (sourceType === 'shared') return t('Shared');
  if (sourceType === 'workspace') return t('Workspace');
  if (sourceType === 'plugin') return t('Plugin');
  return sourceType || t('Unknown');
}

function skillSourceDisplayLabel(skill: Pick<OpsSkill, 'source_type' | 'plugin_name'>, t: TFunction): string {
  if (skill.source_type === 'plugin' && skill.plugin_name) return skill.plugin_name;
  return skillSourceLabel(skill.source_type, t);
}

function shortDigest(value: string | undefined): string {
  if (!value) return '—';
  const [algorithm, digest] = value.split(':', 2);
  if (!digest) return value.length > 18 ? `${value.slice(0, 18)}…` : value;
  return `${algorithm}:${digest.slice(0, 12)}`;
}

function RawJsonPanel({ title, value }: { title: string; value: unknown }) {
  return (
    <details className="rounded-lg border border-border bg-card px-3 py-2">
      <summary className="cursor-pointer text-xs font-medium text-foreground select-none">{title}</summary>
      <pre className="mt-2 max-h-72 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-foreground">
        {JSON.stringify(value, null, 2)}
      </pre>
    </details>
  );
}

function OpsShell({ error, children }: { error?: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      {error && <Alert tone="danger">{error}</Alert>}
      {children}
    </section>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-muted/25 px-3.5 py-2.5">
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 truncate font-mono text-xs font-semibold text-foreground">{value}</dd>
    </div>
  );
}
