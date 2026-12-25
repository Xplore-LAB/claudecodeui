import { useTranslation } from 'react-i18next';

import { cn } from '@/shared/utils';

/** Used by both chat composer status lines to show an elapsed time without live announcements each second. */
export default function TurnElapsed({ seconds, kind, compact = false }: { seconds: number; kind: 'elapsed' | 'waiting' | 'total'; compact?: boolean }) {
  const { t } = useTranslation('chat');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const time = [hours > 0 ? hours : null, minutes, seconds % 60]
    .filter((part) => part !== null)
    .map((part) => String(part).padStart(2, '0'))
    .join(':');

  return (
    <span role={kind === 'total' ? undefined : 'timer'} aria-live="off" title={t(`turnTiming.${kind}`)}
      className={cn('inline-flex shrink-0 items-baseline rounded-md bg-muted text-xs font-medium text-foreground',
        compact ? 'gap-1 px-1.5' : 'gap-1.5 px-2 py-0.5')}>
      <span className={compact ? 'sr-only sm:not-sr-only' : undefined}>{t(`turnTiming.${kind}`)}</span>{' '}
      <span className="font-mono tabular-nums">{time}</span>
    </span>
  );
}
