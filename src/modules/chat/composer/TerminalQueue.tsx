import { useState } from 'react';
import { ArrowUpToLine, ChevronRight, ListOrdered } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useListMotion } from '@/shared/hooks/useListMotion';
import { ComposerDialog } from '@/modules/chat/composer/ComposerDialog';
import { api, readApiJson } from '@/shared/api';
import type { TerminalQueueItem } from '@/shared/types';

/** Used by the chat module to show one compact preview and manage the native pending list. */
export function TerminalQueue({ sessionId, items, refresh }: {
  sessionId: string; items: TerminalQueueItem[]; refresh: () => void;
}) {
  const { t } = useTranslation('chat');
  // Keep the queue out of the transcript and expand it only on demand.
  const [open, setOpen] = useState(false);
  // Freeze controls until the selected native mutation is acknowledged.
  const [busy, setBusy] = useState(false);
  // A consumed item cannot be moved or recalled.
  const [failed, setFailed] = useState(false);
  const rowsRef = useListMotion<HTMLOListElement>(JSON.stringify(items.map(item => item.id)), open);
  const label = t('terminalChat.pendingCount', { count: items.length });
  const change = async (id: string, action: 'first' | 'cancel') => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await api.changeTerminalQueue(sessionId, id, action, { signal: controller.signal });
      const { data } = await readApiJson<{ data: { updated: boolean } }>(response);
      if (!data?.updated) setFailed(true);
    } catch { setFailed(true); }
    finally {
      window.clearTimeout(timer);
      setBusy(false);
      refresh();
    }
  };

  return <>
    <button type="button" onClick={() => { setOpen(true); setFailed(false); refresh(); }} aria-haspopup="dialog"
      className="terminal-queue-summary mx-auto mb-1 flex min-h-10 w-full max-w-[var(--chat-column,54.25rem)] items-center gap-2 rounded-xl bg-muted/70 px-3 text-left text-xs hover:bg-accent">
      <ListOrdered aria-hidden className="size-4 shrink-0 text-primary" />
      <span className="shrink-0 font-medium" aria-live="polite"><span className="queue-count" key={items.length}>{label}</span></span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{items[0].preview || t('terminalChat.queuedInput')}</span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
    <ComposerDialog title={label} open={open} onOpenChange={setOpen} busy={busy}>
      <p className="text-sm text-muted-foreground">{t('terminalChat.queueHint')}</p>
      {failed && <p role="alert" className="text-sm text-destructive">{t('terminalChat.queueChanged')}</p>}
      <ol className="relative divide-y divide-border" ref={rowsRef}>
        {items.map(({ id, preview }, index) => <li key={id} data-motion-id={id} className="relative flex items-start gap-3 pt-3">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs tabular-nums">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm leading-6">{preview || t('terminalChat.queuedInput')}</p>
            <div className="flex justify-end gap-2 text-xs font-medium">
              {index > 0 && <button type="button" disabled={busy} onClick={() => void change(id, 'first')}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-primary hover:bg-accent disabled:opacity-50">
                <ArrowUpToLine aria-hidden className="size-4" />{t('terminalChat.moveFirst')}
              </button>}
              <button type="button" disabled={busy} onClick={() => void change(id, 'cancel')}
                className="min-h-11 rounded-lg px-2 text-muted-foreground hover:bg-accent hover:text-destructive disabled:opacity-50">
                {t('terminalChat.cancelQueue')}
              </button>
            </div>
          </div>
        </li>)}
      </ol>
    </ComposerDialog>
  </>;
}
