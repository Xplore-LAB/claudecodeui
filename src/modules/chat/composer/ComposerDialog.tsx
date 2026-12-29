import { useId } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';

type ComposerDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  busy?: boolean;
};

/** Shared layout for the chat composer's account picker and draft preview. */
export function ComposerDialog({ open, onOpenChange, title, children, footer, busy }: ComposerDialogProps) {
  const titleId = useId();
  const { t } = useTranslation('common');
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }}>
      <DialogContent aria-labelledby={titleId}
        className="flex max-h-[85dvh] w-[calc(100%-2rem)] max-w-md flex-col overflow-hidden rounded-2xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-4 py-2.5 sm:px-5">
          <DialogTitle id={titleId} className="not-sr-only min-w-0 text-base font-semibold">{title}</DialogTitle>
          <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 rounded-lg text-muted-foreground"
            aria-label={t('buttons.close', { defaultValue: 'Close' })} disabled={busy} onClick={() => onOpenChange(false)}>
            <X className="size-4" aria-hidden />
          </Button>
        </header>
        <div data-list-viewport className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">{children}</div>
        {footer && <footer className="grid shrink-0 grid-cols-2 gap-2 border-t border-border/60 px-4 py-3 sm:flex sm:justify-end sm:px-5">
          {footer}
        </footer>}
      </DialogContent>
    </Dialog>
  );
}
