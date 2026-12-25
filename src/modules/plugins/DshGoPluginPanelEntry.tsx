import { useState } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { DshGoPluginPanels, type DshGoPanel } from '@/modules/plugins/DshGoPluginPanels';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';
import { cn } from '@/shared/utils';

/** Used by the chat toolbar to open bridge-provided panels without leaving the conversation. */
export function DshGoPluginPanelEntry({ sessionId, initialPanel, label, triggerClassName, triggerContent }: {
  sessionId?: string; initialPanel?: DshGoPanel; label?: string; triggerClassName?: string; triggerContent?: ReactNode;
}) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const title = initialPanel?.title ?? t('pluginSettings.dshGoPanels', { defaultValue: 'DSH Go 插件面板' });
  const close = () => setOpen(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger title={label} aria-label={label} className={cn('rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground', triggerClassName)}>
        {triggerContent ?? label ?? title}
      </DialogTrigger>
      <DialogContent aria-label={title} className="flex max-h-[85dvh] w-[calc(100%-1.5rem)] max-w-xl flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2">
          <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
          <button type="button" onClick={close} aria-label={t('pluginSettings.dshGoClose', { defaultValue: '关闭插件面板' })}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="size-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto px-4 py-3" tabIndex={0} aria-label={title}>
          <DshGoPluginPanels initialPanel={initialPanel} sessionId={sessionId} autoLoad onRunCommand={close} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
