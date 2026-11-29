import { useTranslation } from 'react-i18next';
import { FileText, FolderInput, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import MobileDrilldownBar from '../MobileDrilldownBar';
import type { RecallWorkspaceViewModel } from './types';
import { nameOf } from './utils';

type Props = Pick<RecallWorkspaceViewModel, 'state' | 'hasUnsavedChanges' | 'detailOpen' | 'editorRef' | 'actions'>;

export default function RecallEditor({ state, hasUnsavedChanges, detailOpen, editorRef, actions }: Props) {
  const { t } = useTranslation();
  const title = state.editing
    ? state.creating ? t('New recall entry') : t('Edit recall entry')
    : state.current ? nameOf(state.current.path) : t('Select a recall entry');
  const subtitle = state.editing
    ? state.draftPath
    : state.current?.path || t('Open from the file list on the left, or create a new recall entry.');

  return (
    <section
      ref={editorRef}
      aria-labelledby="recall-editor-title"
      aria-busy={state.busy}
      className={cn('min-w-0', detailOpen ? 'block' : 'hidden md:block')}
    >
      <MobileDrilldownBar
        label={t('Recall Entries')}
        title={title}
        backLabel={t('Back to files')}
        onBack={actions.backToFileList}
      />

      <Card className="gap-0 overflow-hidden py-0">
        <header className="flex flex-col gap-3 border-b border-border/70 px-5 py-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2
              id="recall-editor-title"
              title={title}
              className="truncate text-base font-semibold tracking-tight text-foreground"
            >
              {title}
            </h2>
            <p
              title={subtitle}
              className="mt-1 truncate font-mono text-xs text-muted-foreground"
            >
              {subtitle}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {!state.editing && state.current && (
              <>
                <Button type="button" variant="outline" size="sm" onClick={actions.startEdit}>
                  <Pencil className="size-3.5" />
                  {t('Edit')}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={actions.requestMove}>
                  <FolderInput className="size-3.5" />
                  {t('Move')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={actions.requestDelete}
                  className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  {t('Delete')}
                </Button>
              </>
            )}
            {state.editing && (
              <>
                <Button type="button" variant="outline" size="sm" onClick={actions.cancelEdit}>
                  {t('Cancel')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={actions.saveRecall}
                  disabled={state.busy || !hasUnsavedChanges}
                >
                  <Save className="size-3.5" />
                  {t('Save')}
                </Button>
              </>
            )}
          </div>
        </header>

        {state.editing ? (
          <div className="grid gap-4 p-5">
            <div className="grid gap-1.5">
              <Label htmlFor="recall-draft-path">{t('Path')}</Label>
              <Input
                id="recall-draft-path"
                name="path"
                autoComplete="off"
                spellCheck={false}
                value={state.draftPath}
                onChange={(event) => actions.setDraftPath(event.target.value)}
                disabled={!state.creating || state.busy}
                className="font-mono text-xs"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="recall-draft-content">{t('Content')}</Label>
              <Textarea
                id="recall-draft-content"
                name="content"
                aria-describedby="recall-draft-meta"
                value={state.draftContent}
                onChange={(event) => actions.setDraftContent(event.target.value)}
                disabled={state.busy}
                spellCheck={false}
                className="min-h-[380px] resize-y font-mono text-xs leading-6"
              />
            </div>
            <small id="recall-draft-meta" aria-live="polite" className="text-xs text-muted-foreground">
              {t('{{count}} characters · Draft saved automatically in current browser session', { count: state.draftContent.length })}
            </small>
          </div>
        ) : state.current ? (
          <div className="p-5">
            <pre className="m-0 max-h-[calc(100vh-290px)] min-h-[360px] overflow-auto rounded-lg border border-border bg-muted/25 p-4 font-mono text-xs leading-6 whitespace-pre-wrap break-words text-foreground">
              {state.current.content}
            </pre>
          </div>
        ) : (
          <div className="p-5">
            <EmptyState
              icon={FileText}
              title={t('No recall entry open')}
              description={t('Select a file or create a new recall entry.')}
              action={(
                <Button type="button" size="sm" onClick={actions.startNew}>
                  <Plus className="size-4" />
                  {t('New recall entry')}
                </Button>
              )}
              className="py-16"
            />
          </div>
        )}
      </Card>
    </section>
  );
}
