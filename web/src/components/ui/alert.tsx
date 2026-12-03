import * as React from 'react';
import { CircleAlert, CircleCheck, Info } from 'lucide-react';
import { cn } from '@/lib/utils';

type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const toneClasses: Record<AlertTone, string> = {
  info: 'border-blue-200/80 bg-blue-50/70 text-blue-950 dark:border-blue-900/80 dark:bg-blue-950/30 dark:text-blue-100',
  success:
    'border-emerald-200/80 bg-emerald-50/70 text-emerald-950 dark:border-emerald-900/80 dark:bg-emerald-950/30 dark:text-emerald-100',
  warning:
    'border-amber-200/80 bg-amber-50/70 text-amber-950 dark:border-amber-900/80 dark:bg-amber-950/30 dark:text-amber-100',
  danger:
    'border-red-200/80 bg-red-50/70 text-red-950 dark:border-red-900/80 dark:bg-red-950/30 dark:text-red-100',
};

const toneIcons = {
  info: Info,
  success: CircleCheck,
  warning: CircleAlert,
  danger: CircleAlert,
};

function Alert({
  tone = 'info',
  title,
  children,
  className,
  role,
  ...props
}: React.ComponentProps<'div'> & { tone?: AlertTone; title?: React.ReactNode }) {
  const Icon = toneIcons[tone];
  const resolvedRole = role ?? (tone === 'danger' ? 'alert' : tone === 'success' ? 'status' : undefined);
  return (
    <div
      data-slot="alert"
      role={resolvedRole}
      className={cn(
        'flex min-w-0 max-w-full gap-3 rounded-lg border px-3.5 py-3 text-sm',
        toneClasses[tone],
        className,
      )}
      {...props}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 overflow-hidden">
        {title && <div className="font-medium break-words [overflow-wrap:anywhere]">{title}</div>}
        <div className={cn('leading-5 break-words [overflow-wrap:anywhere]', title && 'mt-1 opacity-85')}>
          {children}
        </div>
      </div>
    </div>
  );
}

export { Alert };
export type { AlertTone };
