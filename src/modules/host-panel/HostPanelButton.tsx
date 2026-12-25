import { useEffect, useState } from 'react';
import { Activity, ArrowLeft, ArrowRight, Cpu, HardDrive, MemoryStick, Microchip, X } from 'lucide-react';

import { manageHostPanel, readHostSnapshot, type HostSnapshot } from '@/shared/api';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';

function capacity({ used, total }: HostSnapshot['disk']) {
  const unit = total >= 2 ** 40 ? 'TiB' : 'GiB';
  const divisor = unit === 'TiB' ? 2 ** 40 : 2 ** 30;
  return { value: Math.round(100 * used / total), note: (used / divisor).toFixed(1) + ' / ' + (total / divisor).toFixed(1) + ' ' + unit };
}

function ResourceCards({ data }: { data: HostSnapshot }) {
  const tiles = [
    { label: 'CPU', icon: Cpu, value: data.cpu, note: '处理器使用率' },
    { label: 'GPU', icon: Microchip, value: data.gpu?.usage ?? null,
      note: data.gpu ? [data.gpu.name, data.gpu.temperature != null && data.gpu.temperature + ' °C'].filter(Boolean).join(' · ') : '暂无数据' },
    { label: '系统内存', icon: MemoryStick, ...capacity(data.memory) },
    { label: '根分区', icon: HardDrive, ...capacity(data.disk) },
  ];
  return <div className="grid grid-cols-2 gap-3">{tiles.map(({ label, icon: Icon, value, note }) =>
    <div key={label} className="min-w-0 rounded-xl border border-border bg-muted/30 p-3 sm:p-5">
      <div className="flex items-center gap-2 text-sm"><Icon size={16} />{label}</div>
      <div className="my-2 text-2xl font-semibold tabular-nums">{value == null ? '—' : value + '%'}</div>
      <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-muted">
        <div className={value != null && value >= 90 ? 'h-full bg-amber-500' : 'h-full bg-teal-500'} style={{ width: (value ?? 0) + '%' }} />
      </div>
      <div className="text-xs text-muted-foreground">{note}</div>
    </div>)}</div>;
}

function Dashboard({ detail, showDetails }: { detail: boolean; showDetails: () => void }) {
  // Keep the last successful snapshot visible between samples.
  const [data, setData] = useState<HostSnapshot>();
  // Show the current connection failure without hiding the close control.
  const [error, setError] = useState('');
  // Mount the frame only after the server accepts the owner session.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function update() {
      try {
        if (detail) {
          await manageHostPanel('open');
          if (controller.signal.aborted) { void manageHostPanel('close').catch(() => {}); return; }
          setError(''); setReady(true);
          timer = window.setInterval(() => {
            void manageHostPanel('renew').catch(() => {
              window.clearInterval(timer);
              setReady(false);
              setError('管理连接已过期，请返回概览重新打开');
            });
          }, 60000);
        } else {
          const snapshot = await readHostSnapshot(controller.signal);
          if (!controller.signal.aborted) { setData(snapshot); setError(''); }
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '连接失败');
      } finally {
        if (!detail && !controller.signal.aborted) timer = window.setTimeout(update, 5000);
      }
    }
    void update();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (detail) { setReady(false); void manageHostPanel('close').catch(() => {}); }
    };
  }, [detail]);
  if (detail && ready) return <iframe title="Cockpit" className="min-h-0 w-full flex-1 border-0 bg-white" src={import.meta.env.BASE_URL + 'host-panel/'} />;
  return <div className="overflow-y-auto p-4 sm:p-6">
    {error && <p role="alert" className="mb-3 text-sm text-amber-600">{error}</p>}
    {!error && (detail || !data) && <p role="status">正在连接服务器…</p>}
    {!detail && data && <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 text-sm">
        <strong>{data.host}</strong><span className="text-xs text-muted-foreground">更新于 {new Date(data.time).toLocaleTimeString()} · 每 5 秒</span>
      </div>
      <ResourceCards data={data} />
      <button onClick={showDetails} type="button" className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 text-sm font-medium text-primary-foreground">
        详细管理 · Cockpit <ArrowRight size={16} />
      </button>
      <p className="mt-2 text-center text-xs text-muted-foreground">使用服务器 Linux 账号登录</p>
    </>}
  </div>;
}

/** Shared desktop and mobile sidebar entry for owner monitoring and Cockpit. */
export function HostPanelButton({ compact = false }: { compact?: boolean }) {
  // Closing the dialog releases the panel and stops polling.
  const [open, setOpen] = useState(false);
  // Keep the selected page independent of sidebar re-renders.
  const [detail, setDetail] = useState(false);
  function change(next: boolean) { setOpen(next); if (!next) setDetail(false); }
  return <Dialog open={open} onOpenChange={change}>
    <DialogTrigger aria-label="服务器管理" title="服务器管理" className={compact
      ? 'flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted'
      : 'mb-1 flex h-10 w-full items-center gap-3 rounded-lg px-2 text-sm hover:bg-accent'}>
      <Activity size={18} aria-hidden="true" className="text-teal-600 dark:text-teal-400" />
      {!compact && '服务器管理'}
    </DialogTrigger>
    <DialogContent aria-label="服务器管理" wrapperClassName="z-[200]" className={'flex flex-col gap-0 overflow-hidden bg-background p-0 ' +
      (detail ? 'h-[100dvh] w-screen max-w-none rounded-none sm:h-[96dvh] sm:w-[97vw] sm:max-w-none' : 'max-h-[94dvh] w-[94vw] max-w-lg')}>
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        {detail && <button type="button" aria-label="返回概览" onClick={() => setDetail(false)} className="rounded-lg p-2 hover:bg-muted"><ArrowLeft size={20} /></button>}
        <DialogTitle className="flex-1 pl-1 text-base">{detail ? 'Cockpit' : '服务器管理'}</DialogTitle>
        <button type="button" aria-label="关闭服务器管理" className="rounded-lg p-2 hover:bg-muted" onClick={() => change(false)}><X size={20} /></button>
      </div>
      {open && <Dashboard detail={detail} showDetails={() => setDetail(true)} />}
    </DialogContent>
  </Dialog>;
}
