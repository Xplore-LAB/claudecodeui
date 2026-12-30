import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import type { TFunction } from 'i18next';

import type { CodexQuotaWindow } from '@/shared/types';
import { cn, formatQuotaDuration } from '@/shared/utils';

function timeUntilReset(milliseconds: number, t: TFunction<'sidebar'>) {
  if (milliseconds <= 0) return t('codexQuota.awaitingUpdate');
  const total = Math.ceil(milliseconds / 60_000);
  const minutes = total % 60;
  const hours = Math.floor(total / 60);
  const days = Math.floor(hours / 24);
  const duration = [
    days && t('codexQuota.days', { count: days }),
    hours % 24 && t('codexQuota.hours', { count: hours % 24 }),
    minutes && t('codexQuota.minutes', { count: minutes }),
  ].filter(Boolean).join(' ');
  return t('codexQuota.resetIn', { duration });
}

/** Sidebar Codex and AGY details show remaining quota against the last response, never an inferred refill. */
export function QuotaWindowRow({ bucket, checkedAt, fallback }: {
  bucket: CodexQuotaWindow;
  checkedAt: number;
  fallback?: string;
}) {
  const { t, i18n } = useTranslation('sidebar');
  const locale = i18n.resolvedLanguage || i18n.language;
  const { durationMinutes, remainingPercent, resetsAt } = bucket;
  const label = durationMinutes === null && fallback ? fallback : formatQuotaDuration(durationMinutes, t);
  const remaining = Math.min(100, Math.max(0, remainingPercent));
  const percent = new Intl.NumberFormat(locale, { style: 'percent' }).format(remaining / 100);
  const reset = resetsAt === null ? null : new Date(resetsAt * 1000);

  return (
    <li className="space-y-1.5 tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <span className="font-medium text-foreground">{label} · <span key={percent}
          className={cn('quota-reading inline-block', remaining <= 20 && 'text-amber-800 dark:text-amber-400')}>
          {t('codexQuota.remaining', { percent })}
        </span></span>
        {reset && <span>{timeUntilReset(reset.getTime() - checkedAt, t)}</span>}
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full origin-left rounded-full motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out rtl:origin-right',
          remaining <= 20 ? 'bg-amber-500' : 'bg-primary/75')} style={{ transform: 'scaleX(' + remaining / 100 + ')' }} />
      </div>
      {reset && <time className="block text-[11px]" dateTime={reset.toISOString()}>
        {t('codexQuota.resetsAt', { time: reset.toLocaleString(locale, {
          month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
        }) })}
      </time>}
    </li>
  );
}

/** The two sidebar quota panels refresh on demand as well as on their existing background schedule. */
export function QuotaRefresh({ checkedAt, busy, onRefresh }: {
  checkedAt: number;
  busy: boolean;
  onRefresh: () => void;
}) {
  const { t, i18n } = useTranslation('sidebar');
  const time = new Date(checkedAt).toLocaleTimeString(i18n.resolvedLanguage || i18n.language,
    { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-1">
      <span className="tabular-nums text-muted-foreground">{t('codexQuota.checkedAt', { time })}</span>
      <button type="button" disabled={busy} aria-busy={busy} onClick={onRefresh}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 font-medium hover:bg-accent disabled:opacity-60">
        <RefreshCw size={14} aria-hidden className={busy ? 'motion-safe:animate-spin' : undefined} />
        {t('codexQuota.refreshQuota')}
      </button>
    </div>
  );
}
