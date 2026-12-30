import { useEffect, useRef, useState } from 'react';
import { ArrowUpToLine, ChevronRight, ListOrdered, Loader2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useListMotion } from '@/shared/hooks/useListMotion';
import { ComposerDialog } from '@/modules/chat/composer/ComposerDialog';
import { api, ApiRequestError, readApiJson } from '@/shared/api';
import type { TerminalQueueAction, TerminalQueueItem } from '@/shared/types';

type TerminalQueueProps = {
  sessionId: string;
  items: TerminalQueueItem[];
  startedAt: number | null;
  canSteer: boolean;
  disabled: boolean;
  refresh: () => void;
  onSteered: () => void;
};

/** Used by the chat composer for quick actions on a single item and management of the native pending list. */
export function TerminalQueue({ sessionId, items, startedAt, canSteer, disabled, refresh, onSteered }: TerminalQueueProps) {
  const { t } = useTranslation('chat');
  const { t: common } = useTranslation('common');
  // Keep the list closed when a later message arrives after the queue emptied.
  const [open, setOpen] = useState(false);
  if (open && !items.length) setOpen(false);
  // Show progress on the exact operation and freeze other actions while it runs.
  const [pending, setPending] = useState<{ id: string; action: TerminalQueueAction } | null>(null);
  // Keep feedback visible even if the final item disappears during an activity poll.
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 1900);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const rowsRef = useListMotion<HTMLOListElement>(JSON.stringify(items.map(item => item.id)), open);
  const label = t('terminalChat.pendingCount', { count: items.length });
  const change = async (id: string, action: TerminalQueueAction) => {
    if (disabled || request.current || (action === 'steer' && !canSteer)) return;
    setPending({ id, action });
    setNotice(null);
    const controller = new AbortController();
    request.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await api.changeTerminalQueue(sessionId, id, action, { signal: controller.signal, startedAt });
      const { data } = await readApiJson<{ data: { updated: boolean } }>(response);
      if (request.current !== controller) return;
      if (!data?.updated) throw new Error();
      setNotice({ error: false, text: t(action === 'cancel' ? 'terminalChat.queueRecalled'
        : action === 'first' ? 'terminalChat.queueFirst' : 'terminalChat.receipts.steered') });
      if (action === 'steer') onSteered();
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.code : undefined;
      const key = code === 'TERMINAL_QUEUE_CHANGED' ? 'queueChanged'
        : code === 'TERMINAL_TURN_CHANGED' ? 'queueTurnChanged'
        : code === 'TERMINAL_QUEUE_UNSUPPORTED' || code === 'INVALID_TERMINAL_MESSAGE' ? 'queueUnsupported'
        : code === 'TERMINAL_INPUT_FAILED' ? 'queueNotReady' : 'queueUnconfirmed';
      if (request.current === controller) setNotice({ error: true, text: t(`terminalChat.${key}`) });
    } finally {
      window.clearTimeout(timer);
      if (request.current === controller) {
        request.current = null;
        setPending(null);
        refresh();
      }
    }
  };

  const controls = (id: string, index: number) => {
    const busy = disabled || Boolean(pending);
    const progress = (action: TerminalQueueAction) => pending?.id === id && pending.action === action
      ? <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" /> : null;
    const button = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg px-2 hover:bg-accent disabled:opacity-50';
    return <div key={id} className="flex shrink-0 flex-wrap items-center justify-end text-xs font-medium">
      {index > 0 && <button type="button" disabled={busy} onClick={() => void change(id, 'first')} className={button}>
        {progress('first') ?? <ArrowUpToLine aria-hidden className="size-3.5" />}{t('terminalChat.moveFirst')}
      </button>}
      <button type="button" disabled={busy} onClick={() => void change(id, 'cancel')}
        className={button + ' text-muted-foreground hover:text-destructive'}>
        {progress('cancel')}{t('terminalChat.cancelQueue')}
      </button>
      {canSteer && <button type="button" disabled={busy} onClick={() => void change(id, 'steer')}
        title={t('terminalChat.steerHint')} className={button + ' text-primary'}>
        {progress('steer')}{t('terminalChat.steerQueued')}
      </button>}
    </div>;
  };
  const feedback = notice && <div role={notice.error ? 'alert' : 'status'}
    className={'terminal-queue-notice flex items-center justify-between px-2 py-1 text-xs ' + (notice.error ? 'text-destructive' : 'text-muted-foreground')}>
    {notice.text}
    {notice.error && <button type="button" className="grid size-9 shrink-0 place-items-center" onClick={() => setNotice(null)}
      aria-label={common('buttons.close')}><X aria-hidden className="size-4" /></button>}
  </div>;
  if (!items.length && !notice && !pending) return null;
  return <div className="mx-auto mb-1 w-full max-w-[var(--chat-column,54.25rem)]">
    {items.length > 0 && <div className="terminal-queue-summary flex items-center rounded-xl bg-muted/70 pr-1">
      <button type="button" onClick={() => { setOpen(true); refresh(); }} aria-haspopup="dialog"
        className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded-xl px-2 text-left text-xs hover:bg-accent">
        <ListOrdered aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium" aria-live="polite"><span className="queue-count" key={items.length}>{label}</span></span>
        <span key={items[0].id} className="queue-preview min-w-0 flex-1 truncate text-muted-foreground">{items[0].preview || t('terminalChat.queuedInput')}</span>
        {items.length > 1 && <span className="shrink-0 font-medium text-primary">{t('terminalChat.manageQueue')}</span>}
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {items.length === 1 && !open && controls(items[0].id, 0)}
    </div>}
    {!open && feedback}
    <ComposerDialog title={label} open={open} onOpenChange={setOpen} busy={Boolean(pending)}>
      <p className="text-sm text-muted-foreground">{t(canSteer ? 'terminalChat.queueActions' : 'terminalChat.queueHint')}</p>
      {open && feedback}
      <ol className="relative divide-y divide-border" ref={rowsRef}>
        {items.map(({ id, preview }, index) => <li key={id} data-motion-id={id} className="relative flex items-start gap-2 pt-3">
          <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs tabular-nums">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm leading-6">{preview || t('terminalChat.queuedInput')}</p>
            {controls(id, index)}
          </div>
        </li>)}
      </ol>
    </ComposerDialog>
  </div>;
}
