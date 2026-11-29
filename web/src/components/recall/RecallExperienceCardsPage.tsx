import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ChevronRight, FileText, Search, Tags } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { api, encodePathSegments } from '../../api/client';
import { formatTime } from '../../lib/time';
import MobileDrilldownBar from '../MobileDrilldownBar';
import type { Recall, RecallCardSummary } from './types';
import { formatBytes, nameOf, normalizePath } from './utils';

type StatusFilter = 'all' | 'active' | 'inbox' | 'history';
type CardPathMeta = { project: string; status: string; cardType: string };
type Props = { entries: RecallCardSummary[]; loading: boolean };

export default function RecallExperienceCardsPage({ entries, loading }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedPath, setSelectedPath] = useState('');
  const [selected, setSelected] = useState<Recall | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const detailRequestRef = useRef(0);

  const statusFilters = useMemo<Array<{ value: StatusFilter; label: string }>>(() => [
    { value: 'all', label: t('All') },
    { value: 'active', label: t('Active') },
    { value: 'inbox', label: t('Inbox') },
    { value: 'history', label: t('History') },
  ], [t]);

  const cards = useMemo(
    () => [...entries].sort((left, right) => left.path.localeCompare(right.path)),
    [entries],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cards.filter((entry) => {
      if (statusFilter !== 'all' && statusGroup(entry.status) !== statusFilter) return false;
      if (!needle) return true;
      return [entry.title, entry.project, entry.status, entry.card_type, cardTypeLabel(entry.card_type, t), ...(entry.tags || []), entry.path]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(needle);
    });
  }, [cards, query, statusFilter, t]);

  useEffect(() => {
    if (filtered.length === 0) {
      detailRequestRef.current += 1;
      setSelectedPath('');
      setSelected(null);
      setDetailLoading(false);
      return;
    }
    if (!filtered.some((entry) => entry.path === selectedPath)) void openCard(filtered[0].path, false);
  }, [filtered, selectedPath]);

  async function openCard(path: string, revealOnMobile: boolean) {
    const requestID = ++detailRequestRef.current;
    setSelectedPath(path);
    setDetailLoading(true);
    setError('');
    try {
      const response = await api<{ recall: Recall }>(`/v1/recall/${encodePathSegments(path)}`);
      if (requestID !== detailRequestRef.current) return;
      setSelected(response.recall);
      if (revealOnMobile) setMobileDetailOpen(true);
    } catch (reason) {
      if (requestID !== detailRequestRef.current) return;
      setSelected(null);
      setError(reason instanceof Error ? reason.message : t('Failed to load experience cards'));
    } finally {
      if (requestID === detailRequestRef.current) setDetailLoading(false);
    }
  }

  const activeTitle = selected ? cardTitle(selected) : t('Experience Cards');

  return (
    <section className="grid items-start gap-4 md:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)]">
      <Card
        className={cn(
          'gap-0 overflow-hidden py-0',
          mobileDetailOpen ? 'hidden md:flex' : 'flex',
        )}
      >
        <header className="space-y-3 border-b border-border/70 p-3.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-foreground">{t('Experience Cards')}</h2>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {t('Browse accumulated reusable experiences')}
              </p>
            </div>
            <Badge variant="secondary" className="shrink-0">{cards.length}</Badge>
          </div>

          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_116px] md:grid-cols-1 lg:grid-cols-[minmax(0,1fr)_110px]">
            <div className="relative min-w-0">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t('Search experience cards')}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setMobileDetailOpen(false);
                }}
                placeholder={t('Search cards')}
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Select
              value={statusFilter}
              onValueChange={(value) => {
                setStatusFilter(value as StatusFilter);
                setMobileDetailOpen(false);
              }}
            >
              <SelectTrigger
                aria-label={t('Filter experience card status')}
                size="sm"
                className="h-8 w-full text-xs"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statusFilters.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              <strong className="font-semibold text-foreground">{filtered.length}</strong> {t('cards')}
            </span>
            <span>{query || statusFilter !== 'all' ? t('Filtered results') : t('All')}</span>
          </div>
        </header>

        <div className="divide-y divide-border/60 md:max-h-[calc(100vh-280px)] md:overflow-y-auto">
          {loading && cards.length === 0 ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-3">
              <EmptyState
                icon={FileText}
                title={t('No matching experience cards')}
                description={t('Adjust search query or status filter.')}
                className="px-4 py-8"
              />
            </div>
          ) : (
            filtered.map((entry) => {
              const active = selectedPath === entry.path;
              return (
                <button
                  type="button"
                  key={entry.path}
                  aria-pressed={active}
                  onClick={() => void openCard(entry.path, true)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-2.5 px-3.5 py-3 text-left transition-colors outline-none focus-visible:bg-muted/60',
                    active
                      ? 'bg-primary/[0.07] dark:bg-primary/15'
                      : 'hover:bg-muted/40',
                  )}
                >
                  <span className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
                    <FileText className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <strong className="block truncate text-xs font-semibold text-foreground sm:text-sm">
                      {entry.title}
                    </strong>
                    <small className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                      {entry.project} · {cardTypeLabel(entry.card_type, t)}
                    </small>
                  </span>
                  <CardStatus status={entry.status} t={t} />
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              );
            })
          )}
        </div>
      </Card>

      <section className={cn('min-w-0', mobileDetailOpen ? 'block' : 'hidden md:block')}>
        <MobileDrilldownBar
          label={t('Experience Cards')}
          title={activeTitle}
          backLabel={t('Back to experience cards')}
          onBack={() => setMobileDetailOpen(false)}
        />

        <Card className="gap-5 p-5">
          {error ? (
            <Alert tone="danger" title={t('Failed to load card')}>
              {error}
            </Alert>
          ) : detailLoading && !selected ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-6 w-2/3" />
                <Skeleton className="h-4 w-5/6" />
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
                <Skeleton className="h-14 rounded-lg" />
              </div>
              <Skeleton className="h-40 w-full rounded-lg" />
            </div>
          ) : !selected ? (
            <EmptyState
              icon={FileText}
              title={t('Select an experience card')}
              description={t('View content and source from the left list.')}
              className="py-16"
            />
          ) : (
            <CardDetail recall={selected} t={t} />
          )}
        </Card>
      </section>
    </section>
  );
}

function CardDetail({ recall, t }: { recall: Recall; t: TFunction }) {
  const frontmatter = recall.frontmatter || {};
  const pathMeta = cardPathMeta(recall.path);
  const status = frontmatter.status || pathMeta.status;
  const cardType = frontmatter.card_type || pathMeta.cardType;
  const title = cardTitle(recall);
  const body = cardBody(recall.body || recall.content, title);
  const tags = splitTags(frontmatter.tags);

  return (
    <div className="grid gap-5">
      <header className="flex flex-col gap-3 border-b border-border/70 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <span className="block text-xs font-medium text-primary">
            {frontmatter.project || pathMeta.project} / {cardTypeLabel(cardType, t)}
          </span>
          <h2 className="mt-1 text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            {title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {frontmatter.summary || t('Structured experience card')}
          </p>
        </div>
        <CardStatus status={status} t={t} />
      </header>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Info label={t('Project')} value={frontmatter.project || pathMeta.project} fallback={t('Not recorded')} />
        <Info label={t('Type')} value={cardTypeLabel(cardType, t)} fallback={t('Not recorded')} />
        <Info label={t('Scope')} value={scopeLabel(frontmatter.scope, t)} fallback={t('Not recorded')} />
        <Info label={t('Confidence')} value={confidenceLabel(frontmatter.confidence, t)} fallback={t('Not recorded')} />
      </dl>

      {tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <Tags className="mr-1 size-3.5 text-muted-foreground" />
          {tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="font-normal">
              {tag}
            </Badge>
          ))}
        </div>
      )}

      <section className="rounded-lg border border-border bg-muted/20 p-4">
        <p className="m-0 whitespace-pre-wrap break-words text-sm leading-6 text-foreground">
          {body || t('This card has no content.')}
        </p>
      </section>

      <details className="rounded-lg border border-border bg-card">
        <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-muted-foreground select-none hover:text-foreground">
          {t('Source and technical information')}
        </summary>
        <dl className="grid gap-3 border-t border-border p-4 sm:grid-cols-2">
          <Info label={t('Source')} value={frontmatter.source} fallback={t('Not recorded')} />
          {frontmatter.evidence && <Info label={t('Evidence')} value={frontmatter.evidence} />}
          <Info
            label={t('Updated at')}
            value={formatTime(frontmatter.updated_at || frontmatter.created_at || '', { fallback: t('Not recorded') })}
          />
          <Info label={t('Size')} value={formatBytes(recall.size_bytes)} />
          <div className="min-w-0 rounded-lg border border-border bg-muted/20 px-3 py-2 sm:col-span-2">
            <dt className="text-[11px] font-medium text-muted-foreground">{t('Path')}</dt>
            <dd className="mt-0.5 break-all font-mono text-xs text-foreground">{recall.path}</dd>
          </div>
        </dl>
      </details>
    </div>
  );
}

function CardStatus({ status, t }: { status: string; t: TFunction }) {
  const group = statusGroup(status);
  const variant = group === 'active' ? 'success' : group === 'inbox' ? 'warning' : 'secondary';
  return (
    <Badge variant={variant} className="shrink-0 gap-1.5">
      <span className="size-1.5 rounded-full bg-current" />
      {statusLabel(status, t)}
    </Badge>
  );
}

function Info({ label, value, fallback }: { label: string; value?: string; fallback?: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-muted/20 px-3 py-2">
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-xs font-semibold text-foreground">{value || fallback || '—'}</dd>
    </div>
  );
}

function cardPathMeta(path: string): CardPathMeta {
  const parts = normalizePath(path).split('/');
  const cardsIndex = parts.indexOf('cards');
  return {
    project: parts[cardsIndex + 1] || 'global',
    status: parts[cardsIndex + 2] || 'unknown',
    cardType: parts[cardsIndex + 3] || 'unknown',
  };
}

function cardListTitle(entry: Pick<RecallCardSummary, 'path' | 'title'>): string {
  if (entry.title.trim()) return entry.title.trim();
  return nameOf(entry.path)
    .replace(/\.(md|txt)$/i, '')
    .replace(/--+/g, ' / ')
    .replace(/-/g, ' ');
}

function cardTitle(recall: Recall): string {
  const heading = (recall.body || recall.content).match(/^#\s+(.+)$/m)?.[1]?.trim();
  return heading || cardListTitle({ path: recall.path, title: '' });
}

function cardBody(body: string, title: string): string {
  const trimmed = body.trim();
  const heading = `# ${title}`;
  return trimmed.startsWith(heading) ? trimmed.slice(heading.length).trim() : trimmed;
}

function splitTags(value?: string): string[] {
  if (!value) return [];
  return value.split(',').map((tag) => tag.trim()).filter(Boolean);
}

function statusGroup(status: string): Exclude<StatusFilter, 'all'> {
  const normalized = status.toLowerCase();
  if (normalized === 'active' || normalized === 'verified') return 'active';
  if (normalized === 'inbox' || normalized === 'unverified' || normalized === 'conflicted') return 'inbox';
  return 'history';
}

function statusLabel(status: string, t: TFunction): string {
  switch (status.toLowerCase()) {
    case 'active': return t('Active');
    case 'verified': return t('Verified');
    case 'inbox': return t('Inbox');
    case 'unverified': return t('Unverified');
    case 'conflicted': return t('Conflicted');
    case 'historical': return t('Historical');
    case 'archived': return t('Archived');
    case 'deprecated': return t('Deprecated');
    case 'stale': return t('Stale');
    case 'rejected': return t('Rejected');
    default: return status || t('Unknown');
  }
}

function cardTypeLabel(cardType: string, t: TFunction): string {
  const labels: Record<string, string> = {
    architecture: t('Architecture'),
    anti_pattern: t('Anti-pattern'),
    bug_pattern: t('Bug pattern'),
    decision: t('Decision'),
    deploy_note: t('Deploy note'),
    preference: t('Preference'),
    project_trap: t('Project trap'),
    runbook: t('Runbook'),
  };
  return labels[cardType] || cardType || t('Uncategorized');
}

function scopeLabel(scope: string | undefined, t: TFunction): string {
  if (!scope) return t('Not recorded');
  if (scope === 'project') return t('Project');
  if (scope === 'global' || scope === 'shared') return t('Global');
  if (scope === 'device') return t('Device');
  if (scope === 'user') return t('User');
  return scope;
}

function confidenceLabel(confidence: string | undefined, t: TFunction): string {
  if (!confidence) return t('Not recorded');
  if (confidence === 'high') return t('High');
  if (confidence === 'medium') return t('Medium');
  if (confidence === 'low') return t('Low');
  return confidence;
}
