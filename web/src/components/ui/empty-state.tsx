import type { ComponentType, ReactNode } from 'react';
import { cn } from '@/lib/utils';

function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: ComponentType<{ className?: string }>;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('rounded-xl border border-dashed border-border bg-muted/25 px-6 py-10 text-center', className)}>
      <span className="mx-auto mb-3 grid size-10 place-items-center rounded-full border border-border bg-card">
        <Icon className="size-5 text-muted-foreground" />
      </span>
      <div className="text-sm font-medium text-foreground">{title}</div>
      {description && <p className="mx-auto mt-1 max-w-lg text-sm leading-6 text-muted-foreground">{description}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export { EmptyState };
