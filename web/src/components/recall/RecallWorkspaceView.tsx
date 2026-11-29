import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, Cpu, Layers } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { RecallPage, RecallWorkspaceViewModel } from './types';
import RecallActionDialog from './RecallActionDialog';
import RecallEditor from './RecallEditor';
import RecallExperienceCardsPage from './RecallExperienceCardsPage';
import RecallFileBrowser from './RecallFileBrowser';
import RecallNoticeArea from './RecallNoticeArea';
import RecallStats from './RecallStats';
import RecallVectorRecallPage from './RecallVectorRecallPage';

type Props = RecallWorkspaceViewModel & {
  page: RecallPage;
  onNavigate: (page: RecallPage) => void;
};

export default function RecallWorkspaceView(props: Props) {
  const { t } = useTranslation();

  const recallNavigation = useMemo<Array<{ id: RecallPage; label: string; icon: typeof Archive }>>(() => [
    { id: 'library', label: t('Library'), icon: Archive },
    { id: 'cards', label: t('Experience Cards'), icon: Layers },
    { id: 'vectors', label: t('Vector Recall'), icon: Cpu },
  ], [t]);

  function openCardFromTools(path: string) {
    props.onNavigate('library');
    props.actions.openSimilarCard(path);
  }

  return (
    <section className="grid gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={props.page}
          onValueChange={(value) => props.onNavigate(value as RecallPage)}
          className="w-full sm:w-auto"
        >
          <TabsList
            aria-label={t('Recall navigation')}
            className="grid h-10 w-full grid-cols-3 sm:inline-flex sm:w-auto"
          >
            {recallNavigation.map((item) => {
              const Icon = item.icon;
              return (
                <TabsTrigger key={item.id} value={item.id} className="h-8 gap-1.5 px-3 text-xs sm:text-sm">
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        {props.page === 'library' && <RecallStats {...props} />}
      </div>

      <RecallNoticeArea {...props} />
      <RecallActionDialog {...props} />

      {props.page === 'library' && (
        <section className="grid items-start gap-4 md:grid-cols-[280px_minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)]">
          <RecallFileBrowser {...props} />
          <RecallEditor {...props} />
        </section>
      )}
      {props.page === 'cards' && (
        <RecallExperienceCardsPage entries={props.state.cardEntries} loading={props.state.loading} />
      )}
      {props.page === 'vectors' && (
        <RecallVectorRecallPage state={props.state} actions={props.actions} onOpenCard={openCardFromTools} />
      )}
    </section>
  );
}
