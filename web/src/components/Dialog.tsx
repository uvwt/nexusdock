import { useRef, type ReactNode } from 'react';
import {
  Dialog as RadixDialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

export default function Dialog({
  title,
  description,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);

  return (
    <RadixDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={cn(
          'flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0',
          wide ? 'max-w-[980px]' : 'max-w-[620px]',
        )}
        onOpenAutoFocus={(event) => {
          const explicit = bodyRef.current?.querySelector<HTMLElement>('[data-dialog-initial-focus]');
          if (explicit) {
            event.preventDefault();
            explicit.focus();
          }
        }}
      >
        <DialogHeader className="border-b border-border px-6 py-4 pr-12">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div ref={bodyRef} className="nx-dialog-body overflow-y-auto px-6 py-5">
          {children}
        </div>
      </DialogContent>
    </RadixDialog>
  );
}
