import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { clearRecallDraft } from '../../lib/drafts';
import type { RecallWorkspaceViewModel } from './types';

type Props = Pick<RecallWorkspaceViewModel, 'state' | 'actions'>;

export default function RecallNoticeArea({ state, actions }: Props) {
  const { t } = useTranslation();

  if (!state.notice && (!state.draftAvailable || state.editing)) return null;

  return (
    <div className="grid gap-2.5">
      {state.notice && (
        <Alert
          tone={state.notice.danger ? 'danger' : 'success'}
          role={state.notice.danger ? 'alert' : 'status'}
          aria-live={state.notice.danger ? 'assertive' : 'polite'}
          className="items-center py-2.5"
        >
          <div className="flex items-center justify-between gap-3">
            <span className="min-w-0 flex-1 text-xs sm:text-sm">{state.notice.text}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t('Close notification')}
              title={t('Close notification')}
              onClick={actions.clearNotice}
              className="shrink-0 text-current hover:bg-black/5 dark:hover:bg-white/10"
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </Alert>
      )}
      {state.draftAvailable && !state.editing && (
        <Alert tone="info" role="status" aria-live="polite" className="items-center py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-xs sm:text-sm">{t('Unsaved draft detected.')}</span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="xs"
                aria-busy={state.busy}
                disabled={state.loading || state.busy}
                onClick={actions.restoreDraft}
              >
                {state.busy ? t('Restoring…') : t('Restore draft')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  clearRecallDraft();
                  actions.discardDraft();
                }}
              >
                {t('Discard')}
              </Button>
            </div>
          </div>
        </Alert>
      )}
    </div>
  );
}
