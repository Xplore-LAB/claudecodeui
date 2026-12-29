import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, MoreHorizontal, Pin, PinOff, RefreshCw, Search } from 'lucide-react';

import { api, readApiJson } from '@/shared/api';
import { ActionMenu } from '@/shared/ui';

type Sample = {
  at: number;
  auto: boolean;
  memory: {
    total: number; available: number; free: number; swap: number; swapUsed: number; sharedGpu: number;
    cpu: number | null; gpu: number | null; low: boolean;
  };
  sessions: Array<{
    id: string; title: string; queued: number; keep: boolean; canSleep: boolean;
    status: 'running' | 'idle' | 'candidate' | 'queued' | 'approval' | 'protected' | 'sleeping';
    idle: number; mib: number | null;
  }>;
};

const gib = (n: number) => (n / 1024).toFixed(1);
const button = 'inline-flex min-h-10 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';

function MemoryPie({ sample }: { sample: Sample }) {
  const { t } = useTranslation('common', { keyPrefix: 'resourceCenter' });
  const m = sample.memory;
  const free = Math.min(m.total, m.free);
  const gpu = Math.min(m.total - free, m.sharedGpu);
  const terminals = Math.min(m.total - free - gpu, sample.sessions.reduce((n, s) => n + (s.mib ?? 0), 0));
  const slices = [
    { label: t('shared'), value: gpu, color: '#526cda' },
    { label: t('terminals'), value: terminals, color: '#139b91' },
    { label: t('remaining'), value: m.total - free - gpu - terminals, color: '#94a3b8' },
    { label: t('free'), value: free, color: '#ebad48' },
  ].filter(s => s.value > 0);
  let angle = 0;
  const stops = slices.map(s => {
    const start = angle;
    angle += 360 * s.value / m.total;
    return s.color + ' ' + start + 'deg ' + angle + 'deg';
  });
  return <div className="space-y-3 rounded-2xl border border-border p-3 sm:p-4">
    <div className="flex items-center gap-3 sm:gap-7">
      <div role="img" aria-label={t('total') + ' ' + gib(m.total) + ' GiB'}
        className="grid size-24 shrink-0 place-items-center rounded-full sm:size-32" style={{ background: 'conic-gradient(' + stops.join(',') + ')' }}>
        <div className="flex size-[74%] flex-col items-center justify-center rounded-full bg-background text-center">
          <strong className="text-lg tabular-nums leading-tight sm:text-2xl">{gib(m.available)}</strong>
          <span className="text-[10px] text-muted-foreground">{t('available')} GiB</span>
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-1.5 text-xs tabular-nums sm:text-sm">
        <div className="flex justify-between gap-1 font-medium"><span>{t('total')}</span><span>{gib(m.total)} GiB</span></div>
        {slices.map(s => <div key={s.label} className="flex items-center gap-1.5">
          <i className="size-2 shrink-0 rounded-full" style={{ background: s.color }} />
          <span className="min-w-0 flex-1 text-muted-foreground">{s.label}</span>
          <span>{gib(s.value)}</span><span className="hidden w-12 text-right text-muted-foreground sm:inline">{(100 * s.value / m.total).toFixed(1)}%</span>
        </div>)}
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs tabular-nums text-muted-foreground">
      <span>CPU <b className="text-foreground">{m.cpu == null ? '—' : m.cpu + '%'}</b></span>
      <span>GPU <b className="text-foreground">{m.gpu == null ? '—' : m.gpu + '%'}</b></span>
      <span>Swap <b className="text-foreground">{gib(m.swapUsed)} / {gib(m.swap)} GiB</b></span>
    </div>
    {m.low && <div role="status" className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-400">
      <AlertTriangle size={15} className="shrink-0" />{t('low')}</div>}
  </div>;
}

/** Owner's host dialog loads this view only on demand, with no background monitoring traffic. */
export function ResourceCenter() {
  const { t } = useTranslation('common', { keyPrefix: 'resourceCenter' });
  // Keep the most recent reading visible while polling or retrying.
  const [data, setData] = useState<Sample>();
  // Show sampling failures separately from changes rejected by a terminal guard.
  const [error, setError] = useState(false);
  // Filter locally so the list stays responsive across mobile network changes.
  const [query, setQuery] = useState('');
  // One status control can be selected at a time.
  const [filter, setFilter] = useState('all');
  // Require a second, explicit tap before exiting a process.
  const [confirm, setConfirm] = useState('');
  // Serialize intentional changes and retain feedback if an action fails.
  const [pending, setPending] = useState('');
  // Action feedback lives outside list rows that may disappear on refresh.
  const [feedback, setFeedback] = useState<'failed' | 'done' | null>(null);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let controller: AbortController | undefined;
    const update = async () => {
      controller?.abort();
      if (document.hidden) return;
      const request = new AbortController();
      controller = request;
      try {
        const response = await api.terminalResources({ signal: request.signal });
        const result = await readApiJson<{ data: Sample }>(response);
        if (!request.signal.aborted) { setData(result.data); setError(false); }
      } catch { if (!request.signal.aborted) setError(true); }
    };
    refresh.current = update;
    void update();
    const timer = window.setInterval(() => void update(), 10_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      refresh.current = () => {};
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  const change = async (id: string, execute: () => Promise<Response>) => {
    if (pending) return;
    setPending(id); setFeedback(null); setConfirm('');
    try {
      const response = await execute();
      setFeedback(response.ok ? 'done' : 'failed');
    } catch { setFeedback('failed'); }
    finally { setPending(''); refresh.current(); }
  };

  const sessions = data?.sessions ?? [];
  const filters = ['all', 'running', 'queued', 'candidate', 'sleeping'];
  const matches = (s: Sample['sessions'][number], value: string) => value === 'all' ||
    (value === 'queued' ? s.queued > 0 : value === 'candidate' ? s.canSleep && s.status === value : s.status === value);
  const rows = sessions.filter(s => matches(s, filter) && (s.title + ' ' + s.id).toLowerCase().includes(query.trim().toLowerCase()));
  const duration = (ms: number) => ms >= 86400000 ? t('days', { n: Math.floor(ms / 86400000) })
    : ms >= 3600000 ? t('hours', { n: Math.floor(ms / 3600000) }) : t('minutes', { n: Math.floor(ms / 60000) });

  return <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-5 sm:px-5">
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      <span>{data ? t('updated', { time: new Date(data.at).toLocaleTimeString() }) : !error && t('loading')}</span>
      <button className={button} onClick={() => refresh.current()}><RefreshCw size={14} />{t('refresh')}</button>
    </div>
    {error && <p role="alert" className="mb-2 text-sm text-destructive">{t('loadError')}</p>}
    {data && <>
      <MemoryPie sample={data} />
      <div className="my-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('sessions')}</h3>
          <button role="switch" aria-checked={data.auto} disabled={!!pending || error}
            className={button} onClick={() => void change('*', () => api.setTerminalAutomatic(!data.auto))}>
            {t('auto')}<span className={'ml-1 flex h-5 w-9 items-center rounded-full px-0.5 ' + (data.auto ? 'bg-teal-600' : 'bg-slate-400')}>
              <span className={'size-4 rounded-full bg-white motion-safe:transition-transform ' + (data.auto ? 'translate-x-4' : '')} /></span>
          </button>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{t('policy')} {t('tools')}</p>
      </div>
      <div className="sticky top-0 z-10 space-y-2 border-b border-border bg-background py-2">
        <div className="flex flex-wrap gap-1">
          {filters.map(f => <button key={f} aria-pressed={filter === f} onClick={() => { setFilter(f); setConfirm(''); }}
            className="min-h-9 rounded-lg px-2 text-xs tabular-nums text-muted-foreground hover:bg-muted aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-foreground">
            {t(f)} {sessions.filter(s => matches(s, f)).length}</button>)}
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-border px-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring">
          <Search size={15} /><input type="search" className="h-10 min-w-0 flex-1 bg-transparent text-base text-foreground outline-none sm:text-sm"
            value={query} onChange={e => { setQuery(e.target.value); setConfirm(''); }} placeholder={t('find')} aria-label={t('find')} /></label>
        {feedback && <p role="status" className={'text-xs ' + (feedback === 'failed' ? 'text-destructive' : 'text-teal-600')}>{t(feedback)}</p>}
      </div>
      <ul className="divide-y divide-border">
        {rows.map(s => {
          const sleeping = s.status === 'sleeping';
          const title = s.title || t('untitled') + ' · ' + s.id.slice(-6);
          const action = (choice: 'keep' | 'auto' | 'wake' | 'sleep') => void change(s.id, () => api.terminalPower(s.id, choice));
          return <li key={s.id} className="py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>{title}</span>
              <span className="shrink-0 text-xs tabular-nums">{s.mib === null ? '—' : Math.round(s.mib) + ' MiB'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1 text-xs">
              <span className="mr-auto text-muted-foreground">{t(s.status)}
                {s.queued > 0 && s.status !== 'queued' && ' · ' + t('queuedCount', { n: s.queued })}
                {s.canSleep && ' · ' + duration(s.idle)}</span>
              {s.keep && <span className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300">
                <Pin size={13} fill="currentColor" aria-hidden />{t('kept')}
              </span>}
              {pending === s.id ? t('processing') : sleeping
                ? <button disabled={!!pending || error} className={button} onClick={() => action('wake')}>{t('wake')}</button>
                : <>
                  {s.canSleep && <button disabled={!!pending || error} className={button} onClick={() => { setConfirm(s.id); setFeedback(null); }}>{t('sleep')}</button>}
                  {(s.mib !== 0 || s.keep) && <ActionMenu
                    label={t('more', { title })} icon={MoreHorizontal} iconOnly portal variant="ghost" size="icon"
                    triggerClassName="size-10 text-muted-foreground aria-expanded:bg-muted"
                    menuClassName="z-[210] w-[min(260px,calc(100vw-1rem))]"
                    disabled={!!pending || error} onOpenChange={open => { if (open) setConfirm(''); }}
                    items={[{
                      key: s.keep ? 'auto' : 'keep', label: t(s.keep ? 'unpin' : 'keep'), icon: s.keep ? PinOff : Pin,
                      description: t(s.keep ? 'unpinHint' : 'keepHint'), disabled: !!pending || error,
                      onSelect: () => action(s.keep ? 'auto' : 'keep'),
                    }]}
                  />}
                </>}
            </div>
            {confirm === s.id && s.canSleep && <div className="rounded-lg bg-muted px-3 pt-2 text-xs">
              <p>{t('confirm')}</p><div className="flex justify-end gap-3">
                <button className={button} onClick={() => setConfirm('')}>{t('cancel')}</button>
                <button disabled={!!pending || error} className={button} onClick={() => action('sleep')}>{t('verify')}</button>
              </div></div>}
          </li>;
        })}
      </ul>
      {!rows.length && <p className="py-5 text-center text-sm text-muted-foreground">{t('none')}</p>}
      <p className="py-2 text-xs text-muted-foreground">{t('hint')}</p>
    </>}
  </div>;
}
