import { useTranslation } from 'react-i18next';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import Dialog from '../Dialog';
import type { RecallWorkspaceViewModel } from './types';

type Props = Pick<RecallWorkspaceViewModel, 'state' | 'actions'>;

export default function RecallActionDialog({ state, actions }: Props) {
  const { t } = useTranslation();
  const pending = state.pendingAction;
  if (!pending) return null;
  const pendingError = 'error' in pending ? pending.error : undefined;

  return (
    <Dialog
      title={pending.kind === 'move' ? t('Move recall entry') : t('Delete recall entry')}
      description={
        pending.kind === 'move'
          ? t('Changing the path preserves file content and refreshes the currently open recall entry.')
          : t('This permanently deletes the selected recall entry.')
      }
      onClose={() => {
        if (!state.busy) actions.closePendingAction();
      }}
    >
      <div className="grid gap-4">
        {pending.kind === 'move' ? (
          <div className="grid gap-2">
            <Label htmlFor="recall-move-path">{t('New recall path')}</Label>
            <Input
              id="recall-move-path"
              name="path"
              autoComplete="off"
              spellCheck={false}
              data-dialog-initial-focus=""
              aria-invalid={Boolean(pendingError)}
              aria-describedby={pendingError ? 'recall-action-error' : undefined}
              value={pending.nextPath}
              onChange={(event) => actions.updatePendingMovePath(event.target.value)}
              className="font-mono text-xs"
            />
          </div>
        ) : (
          <Alert tone="danger" title={t('Are you sure you want to delete this recall entry?')}>
            <code className="block break-all rounded-md bg-black/5 px-2 py-1 font-mono text-xs dark:bg-white/10">
              {pending.path}
            </code>
          </Alert>
        )}

        {pendingError && (
          <p id="recall-action-error" className="text-xs font-medium text-destructive" role="alert">
            {pendingError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            onClick={actions.closePendingAction}
            disabled={state.busy}
          >
            {t('Cancel')}
          </Button>
          {pending.kind === 'move' ? (
            <Button
              type="button"
              aria-busy={state.busy}
              onClick={actions.confirmMove}
              disabled={state.busy}
            >
              {state.busy ? t('Moving…') : t('Confirm move')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="destructive"
              aria-busy={state.busy}
              onClick={actions.confirmDelete}
              disabled={state.busy}
            >
              {state.busy ? t('Deleting…') : t('Confirm delete')}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
