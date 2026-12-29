import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Loader2, Square, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { LLMProviderLogo } from '@/shared/ui/LLMProviderLogo';
import type { LLMProvider, TerminalActivity } from '@/shared/types';
import { cn } from '@/shared/utils';
import TurnElapsed from '@/modules/chat/composer/TurnElapsed';

type ReplyStatusProps = {
  activity: TerminalActivity;
  sending: boolean;
  isActive: boolean;
  provider?: LLMProvider;
  agentId?: string;
  statusLabel?: string;
  receipt?: string;
  onCheckStatus?: () => void;
  onOpenTerminal?: () => void;
  onStop?: () => void;
};

/** Shared by terminal and ACP chats to show the latest observed turn. */
export default function TerminalReplyStatus({
  activity, sending, isActive, provider, agentId, statusLabel, receipt, onCheckStatus, onOpenTerminal, onStop,
}: ReplyStatusProps) {
  const { t } = useTranslation('chat');
  // Only the visible counter updates each second, without repeated live announcements.
  const [now, setNow] = useState(Date.now);
  const state = sending && activity.state !== 'running' && activity.state !== 'action_required' ? 'sending' : activity.state;
  const busy = state === 'running' || state === 'awaiting';
  const live = busy || state === 'action_required';
  const settled = state === 'completed' || state === 'interrupted' || state === 'failed';
  const output = isActive && (state === 'running' || settled) ? activity.outputPreview : undefined;
  const outputText = output?.join('\n') ?? '';
  const outputViewport = useRef<HTMLDivElement>(null);
  const previousOutput = useRef('');

  useLayoutEffect(() => {
    const viewport = outputViewport.current;
    const previous = previousOutput.current;
    previousOutput.current = outputText;
    if (!viewport || !outputText) return;
    const end = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    if (state !== 'running' || !previous || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      viewport.scrollTop = end;
      return;
    }
    if (outputText === previous) return;
    // Rewind one row when the bounded terminal snapshot rotated in place.
    if (viewport.scrollTop >= end && end > 0) viewport.scrollTop = Math.max(0, end - 16);
    if (viewport.scrollTo) viewport.scrollTo({ top: end, behavior: 'smooth' });
    else viewport.scrollTop = end;
  }, [outputText, state]);

  useEffect(() => {
    if (!live || activity.startedAt === null || !isActive) return;
    const update = () => { if (document.visibilityState !== 'hidden') setNow(Date.now()); };
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [live, activity.startedAt, isActive]);
  if (state === 'unknown') return null;

  const endTime = settled ? activity.updatedAt : Math.max(activity.startedAt ?? 0, activity.serverTime ?? 0, now + (activity.clockOffsetMs ?? 0));
  const measured = settled ? activity.durationMs : undefined;
  const elapsedMs = measured ?? (activity.startedAt !== null && endTime !== null ? endTime - activity.startedAt : null);
  const seconds = elapsedMs !== null && Number.isFinite(elapsedMs) && elapsedMs >= 0 ? Math.floor(elapsedMs / 1000) : null;
  const confirmed = !sending && busy && receipt;
  const attention = ['failed', 'interrupted', 'unconfirmed', 'stopped', 'action_required', 'offline'].includes(state);
  return <div data-reply-state={state} className="terminal-reply-status flex min-h-7 min-w-0 max-w-full flex-1 basis-64 flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs">
    {provider && <LLMProviderLogo provider={provider} agentId={agentId} className="size-4 shrink-0" />}
    <div className={cn('terminal-state-label flex min-w-0 items-center gap-1', busy && 'max-w-[calc(100%-8.5rem)]')} key={confirmed || (sending && busy ? 'sending' : state)}>
      {attention && (state === 'offline'
        ? <WifiOff className="size-3.5 text-amber-600" aria-hidden />
        : <CircleAlert className="size-3.5 text-amber-600" aria-hidden />)}
      {!confirmed && (busy || state === 'sending') && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />}
      {(confirmed || state === 'completed') && <CircleCheck className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />}
      {state === 'completed' && (
        <span aria-hidden="true" className="text-muted-foreground sm:hidden">{t('terminalChat.completedShort', { defaultValue: 'Done' })}</span>
      )}
      <span role="status" aria-live="polite" className={cn('min-w-0 text-muted-foreground', busy && 'truncate', attention && 'font-medium text-amber-700 dark:text-amber-400', state === 'completed' && 'sr-only sm:not-sr-only')}>
        {confirmed && <span className="mr-1.5 font-medium text-emerald-700 dark:text-emerald-400">{confirmed}</span>}
        {sending && busy ? t('terminalChat.states.sending') : confirmed && state === 'awaiting'
          ? t('terminalChat.receipts.waiting') : statusLabel ?? t(`terminalChat.states.${state}`)}
      </span>
    </div>
    {state === 'unconfirmed' && onCheckStatus && <button type="button"
      className="rounded border border-border px-2 py-1 text-foreground hover:bg-muted"
      onClick={onCheckStatus}>{t('terminalChat.checkAgain', { defaultValue: 'Check again' })}</button>}
    {(live || settled) && seconds !== null && <TurnElapsed compact seconds={seconds} kind={settled ? 'total' : state === 'awaiting' ? 'waiting' : 'elapsed'} />}
    {state === 'action_required' && onOpenTerminal && (
      <button type="button" className="ml-auto min-h-9 rounded-lg px-2 font-medium text-amber-700 hover:bg-accent dark:text-amber-400"
        onClick={onOpenTerminal}>{t('terminalChat.viewTerminal', { defaultValue: 'View terminal' })}</button>
    )}
    {live && onStop && (
      <button type="button" className={cn('flex min-h-9 items-center gap-1.5 rounded-lg px-2 font-medium text-muted-foreground hover:bg-accent hover:text-foreground',
        (state !== 'action_required' || !onOpenTerminal) && 'ml-auto')} onClick={onStop}>
        <Square aria-hidden className="size-3 fill-current" />{t('input.stop')}
      </button>
    )}
    {output?.length ? <div className="w-full min-w-0 overflow-hidden rounded-md bg-muted/60 px-2 py-1 font-mono text-[11px] leading-4 text-muted-foreground">
      <div ref={outputViewport} className="max-h-12 overflow-hidden [overflow-anchor:none]" data-terminal-output>
        {output.map((line, index) => <div key={index}
          className={cn('h-4 truncate whitespace-pre', index === 0 && 'font-medium text-foreground')}>{line}</div>)}
      </div>
    </div> : null}
  </div>;
}
