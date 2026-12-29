import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ChevronUp, RefreshCw } from 'lucide-react';

import { PopupDetails } from '@/shared/ui';
import { api, readApiJson } from '@/shared/api';

type AgyQuotaBucket = {
  id: string;
  window: string;
  durationMinutes: number | null;
  remainingPercent: number;
  resetsAt: number | null;
};

type AgyQuotaGroup = {
  name: string;
  buckets: AgyQuotaBucket[];
};

type AgyQuota = {
  groups: AgyQuotaGroup[];
};

const QUOTA_REFRESH_MS = 60_000;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

function formatWindowDuration(minutes: number | null, fallbackWindow: string, t: TFunction<'sidebar'>): string {
  if (minutes === null) return fallbackWindow || t('codexQuota.window');
  if (minutes % MINUTES_PER_DAY === 0) return t('codexQuota.days', { count: minutes / MINUTES_PER_DAY });
  if (minutes % MINUTES_PER_HOUR === 0) return t('codexQuota.hours', { count: minutes / MINUTES_PER_HOUR });
  return t('codexQuota.minutes', { count: minutes });
}

function formatShortGroupName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('gemini')) return 'Gemini';
  if (lower.includes('claude') && lower.includes('gpt')) return 'Claude/GPT';
  if (lower.includes('claude')) return 'Claude';
  return name.replace(/\s+models$/i, '').trim() || name;
}

/** Used by SidebarFooter to show the host AGY account's real-time quota windows above Codex quota. */
export default function SidebarAgyQuota() {
  const { t, i18n } = useTranslation('sidebar');
  // Keep the last response visible during a refresh. An empty groups list indicates unavailable quota.
  const [quota, setQuota] = useState<AgyQuota | null>(null);
  // Tracks manual retry requests when AGY quota is temporarily unavailable.
  const [isRefreshing, setIsRefreshing] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const fetchQuota = useCallback(async (force = false) => {
    const signal = abortRef.current?.signal;
    if (!signal || signal.aborted) return;
    if (!force && (document.hidden || inFlightRef.current)) return;
    inFlightRef.current = true;
    try {
      const response = await api.providers.agyQuota(signal);
      const { data } = await readApiJson<{ data: AgyQuota }>(response);
      if (!signal.aborted) setQuota(data);
    } catch {
      if (!signal.aborted) setQuota({ groups: [] });
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;

    const refresh = () => { void fetchQuota(false); };

    void fetchQuota(false);
    const interval = window.setInterval(refresh, QUOTA_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [fetchQuota]);

  const handleRetry = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await fetchQuota(true);
    } finally {
      setIsRefreshing(false);
    }
  };

  if (quota === null) return null;
  const { groups } = quota;
  if (groups.length === 0) {
    return (
      <button
        type="button"
        title={t('agyQuota.retry')}
        disabled={isRefreshing}
        onClick={() => { void handleRetry(); }}
        className="mb-1 flex min-h-8 w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        <span className="truncate">{t('agyQuota.unavailable')}</span>
        <RefreshCw aria-hidden="true" className={isRefreshing ? 'h-3.5 w-3.5 shrink-0 animate-spin' : 'h-3.5 w-3.5 shrink-0'} />
      </button>
    );
  }

  const locale = i18n.resolvedLanguage || i18n.language;
  const percent = new Intl.NumberFormat(locale, { style: 'percent' });
  const dateTime = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  let summaryEntry: { groupName: string; bucket: AgyQuotaBucket } | undefined;
  for (const group of groups) {
    for (const bucket of group.buckets) {
      if (!summaryEntry || bucket.remainingPercent < summaryEntry.bucket.remainingPercent) {
        summaryEntry = { groupName: group.name, bucket };
      }
    }
  }

  return (
    <PopupDetails className="group relative mb-1 text-xs">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-lg px-2 hover:bg-accent [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{t('agyQuota.title')}</span>
        {summaryEntry && (
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {formatShortGroupName(summaryEntry.groupName)} · {t('codexQuota.remaining', { percent: percent.format(summaryEntry.bucket.remainingPercent / 100) })}
          </span>
        )}
        <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-180" />
      </summary>
      <div className="absolute inset-x-0 bottom-full z-40 mb-1 max-h-[35dvh] space-y-2 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-3 shadow-lg">
        {groups.map((group) => (
          <div key={group.name} className="space-y-1">
            <div className="font-medium text-foreground">{group.name}</div>
            <ul className="space-y-1 text-muted-foreground">
              {group.buckets.map((bucket) => {
                const reset = bucket.resetsAt === null ? null : new Date(bucket.resetsAt * 1000);
                return (
                  <li key={bucket.id} className="flex flex-wrap items-baseline justify-between gap-x-2 tabular-nums">
                    <span className="whitespace-nowrap">
                      {formatWindowDuration(bucket.durationMinutes, bucket.window, t)} · {t('codexQuota.remaining', { percent: percent.format(bucket.remainingPercent / 100) })}
                    </span>
                    {reset && (
                      <time className="whitespace-nowrap" dateTime={reset.toISOString()}>
                        {t('codexQuota.resetsAt', { time: dateTime.format(reset) })}
                      </time>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </PopupDetails>
  );
}
