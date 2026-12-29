import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';

import { useTerminalTurnState } from '@/shared/context/SessionProtectionContext';
import { cn } from '@/shared/utils';

const indicators = {
  running: 'bg-sky-600 dark:bg-sky-400 motion-safe:animate-pulse',
  action_required: 'bg-amber-500 motion-safe:animate-pulse',
  completed: 'bg-emerald-500',
  failed: 'bg-red-500',
  interrupted: 'bg-orange-500',
  idle: 'bg-muted-foreground/40',
};

type SessionTurnStatusProps = {
  sessionId: string;
  running: boolean;
  attention: boolean;
  showLabel?: boolean;
  fallback?: ReactNode;
  t: TFunction;
};

/** Project rows, recent sessions and the workbench share the same live Codex turn status. */
export default function SessionTurnStatus({ sessionId, running, attention, showLabel, fallback, t }: SessionTurnStatusProps) {
  const outcome = useTerminalTurnState(sessionId);
  const state = outcome === 'action_required' ? outcome : running ? 'running' : outcome ?? 'idle';
  const updated = attention && (state === 'idle' || state === 'completed');
  if (!showLabel && !updated && (state === 'idle' || state === 'completed')) return fallback ?? null;
  const label = updated ? t('workbench.updatedActivity', { defaultValue: 'New activity' }) : t(`workbench.${state}`);
  const status = (
    <span className={cn('inline-flex shrink-0 items-center gap-1.5', showLabel ? 'text-xs' : 'text-[11px]',
      updated && 'font-medium text-primary',
      state === 'action_required' && 'font-medium text-amber-800 dark:text-amber-400',
      state === 'failed' && 'text-red-700 dark:text-red-300')}>
      <span role="status" aria-label={label} className={cn('inline-block size-2 shrink-0 rounded-full',
        updated ? 'bg-primary' : indicators[state])} />
      <span aria-hidden>{label}</span>
    </span>
  );
  return updated && fallback ? <>{fallback}{status}</> : status;
}
