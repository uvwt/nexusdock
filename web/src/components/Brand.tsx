import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

// 自托管后端仅对未登录页面放行 /ui/assets/*，通过 BASE_URL（/ui/）拼接，保证登录页与控制台路径都能稳定加载图标。
export const BRAND_ICON_SRC = `${import.meta.env.BASE_URL}assets/nexusdock-icon.png`;

export function BrandName({ className }: { className?: string }) {
  return (
    <strong className={cn('truncate font-semibold tracking-tight text-foreground', className)}>
      Nexus<span className="text-blue-600 dark:text-blue-300">Dock</span>
    </strong>
  );
}

export function SelfHostedBadge({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full border border-border/80 bg-muted/70 px-1.5 py-px text-[10px] leading-4 font-medium whitespace-nowrap text-muted-foreground',
        className,
      )}
    >
      {t('Self-Hosted')}
    </span>
  );
}
