import { useTranslation } from 'react-i18next';
import { ChevronRight, Cpu, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import type { RecallWorkspaceViewModel } from './types';
import { nameOf } from './utils';

type Props = Pick<RecallWorkspaceViewModel, 'state' | 'actions'> & {
  onOpenCard: (path: string) => void;
};

export default function RecallVectorRecallPage({ state, actions, onOpenCard }: Props) {
  const { t } = useTranslation();
  const { embedding, busy } = state;

  return (
    <section className="grid max-w-4xl gap-4">
      <Card className="gap-5 py-5">
        <CardHeader className="px-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted text-foreground">
                <Cpu className="size-4" />
              </span>
              <div className="min-w-0">
                <CardTitle className="text-base">{t('Vector Recall')}</CardTitle>
                <CardDescription className="mt-1">
                  {t('Searches only experience card index for high signal-to-noise semantic recall.')}
                </CardDescription>
              </div>
            </div>
            <Badge
              variant={embedding.status?.reachable ? 'success' : 'warning'}
              className="shrink-0 gap-1.5 self-start"
            >
              <span className="size-1.5 rounded-full bg-current" />
              {embedding.status?.reachable ? t('BGE-M3 reachable') : t('Not ready')}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 px-5">
          <dl className="grid gap-3 sm:grid-cols-3">
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Model')}</dt>
              <dd className="mt-0.5 truncate font-mono text-xs font-semibold text-foreground">
                {embedding.status?.index?.model || embedding.status?.model || t('Unknown')}
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Dimension')}</dt>
              <dd className="mt-0.5 font-mono text-xs font-semibold text-foreground">
                {String(embedding.status?.index?.dimension ?? '—')}
              </dd>
            </div>
            <div className="min-w-0 rounded-lg border border-border bg-muted/20 px-3.5 py-2.5">
              <dt className="text-[11px] font-medium text-muted-foreground">{t('Index')}</dt>
              <dd className="mt-0.5 text-xs font-semibold text-foreground">
                {embedding.status?.index?.count === undefined
                  ? '—'
                  : t('{{count}} items', { count: embedding.status.index.count })}
              </dd>
            </div>
          </dl>

          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-center"
            onSubmit={actions.searchCardEmbeddings}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={t('Search experience cards')}
                value={embedding.query}
                onChange={(event) => actions.setEmbeddingQuery(event.target.value)}
                placeholder={t('Enter natural language to search experience cards')}
                className="pl-9"
              />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button type="submit" disabled={busy}>
                {t('Vector search')}
              </Button>
              <Button type="button" variant="outline" onClick={actions.reindexCards} disabled={busy}>
                <Cpu className="size-4" />
                {t('Rebuild index')}
              </Button>
            </div>
          </form>

          {embedding.results.length === 0 ? (
            <EmptyState
              icon={Search}
              title={t('No vector search results.')}
              className="py-10"
            />
          ) : (
            <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
              {embedding.results.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => onOpenCard(item.path)}
                  className="flex w-full cursor-pointer items-center gap-3 bg-card/60 px-4 py-3 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate text-sm font-semibold text-foreground">
                      {item.title || nameOf(item.path)}
                    </strong>
                    <small className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">
                      {item.path}
                    </small>
                  </div>
                  <Badge variant="info" className="shrink-0 font-mono">
                    {item.score.toFixed(4)}
                  </Badge>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
