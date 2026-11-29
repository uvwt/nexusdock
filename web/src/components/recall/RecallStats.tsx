import { useTranslation } from 'react-i18next';
import { Archive, Folder } from 'lucide-react';
import type { RecallWorkspaceViewModel } from './types';

type Props = Pick<RecallWorkspaceViewModel, 'libraryFileCount' | 'directoryCount'>;

export default function RecallStats({ libraryFileCount, directoryCount }: Props) {
  const { t } = useTranslation();

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:flex sm:items-center">
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 shadow-xs">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Archive className="size-3.5" />
        </span>
        <div className="min-w-0 leading-tight">
          <span className="block text-[11px] text-muted-foreground">{t('Files')}</span>
          <strong className="block text-sm font-semibold text-foreground">{libraryFileCount}</strong>
        </div>
      </div>
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 shadow-xs">
        <span className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Folder className="size-3.5" />
        </span>
        <div className="min-w-0 leading-tight">
          <span className="block text-[11px] text-muted-foreground">{t('Directories')}</span>
          <strong className="block text-sm font-semibold text-foreground">{directoryCount}</strong>
        </div>
      </div>
    </div>
  );
}
