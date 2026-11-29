import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

type MobileDrilldownBarProps = {
  label: string;
  title: string;
  meta?: string;
  backLabel?: string;
  onBack: () => void;
};

export default function MobileDrilldownBar({
  label,
  title,
  meta,
  backLabel,
  onBack,
}: MobileDrilldownBarProps) {
  const { t } = useTranslation();

  return (
    <header className="mobile-drilldown-bar sticky top-[58px] z-10 hidden items-center gap-2.5 rounded-xl border border-border bg-card/95 px-2.5 py-2 shadow-xs backdrop-blur">
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="size-9 shrink-0 rounded-lg"
        onClick={onBack}
        aria-label={backLabel || t('Back to {{label}} list', { label })}
      >
        <ArrowLeft className="size-4" />
      </Button>
      <div className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-medium text-muted-foreground">
          {label}
        </span>
        <strong className="block truncate text-sm font-semibold text-foreground">
          {title}
        </strong>
      </div>
      {meta && (
        <span className="max-w-[116px] shrink-0 truncate rounded-md border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
          {meta}
        </span>
      )}
    </header>
  );
}
