import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Activity, ArrowLeft, ArrowRight, Cpu, HardDrive, MemoryStick, Microchip, X } from 'lucide-react';

import { ResourceCenter } from '@/modules/host-panel/ResourceCenter';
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

function Dashboard({ detail, showDetails, showResources }: { detail: boolean; showDetails: () => void; showResources: () => void }) {
  const { t } = useTranslation('common');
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
      <button onClick={showResources} type="button" className="mt-4 flex min-h-11 w-full items-center justify-between rounded-xl border px-3 text-sm font-medium hover:bg-muted">
        {t('resourceCenter.title')}<ArrowRight size={16} />
      </button>
      <button onClick={showDetails} type="button" className="mt-5 flex w-full items-center justify-center gap-2 rounded-xl bg-primary p-3 text-sm font-medium text-primary-foreground">
        详细管理 · Cockpit <ArrowRight size={16} />
      </button>
      <p className="mt-2 text-center text-xs text-muted-foreground">使用服务器 Linux 账号登录</p>
    </>}
  </div>;
}

/** Sidebar host dashboard and project overview shortcut to owner-only session controls. */
export function HostPanelButton({ compact = false, resourcesOnly = false }: { compact?: boolean; resourcesOnly?: boolean }) {
  const { t } = useTranslation('common');
  // Direct entries skip the dashboard without creating a second, nested modal.
  const [resources, setResources] = useState(resourcesOnly);
  const title = resources ? t('resourceCenter.title') : '服务器管理';
  // Closing the dialog releases the panel and stops polling.
  const [open, setOpen] = useState(false);
  // Keep the selected page independent of sidebar re-renders.
  const [detail, setDetail] = useState(false);
  function change(next: boolean) {
    // Let the current panel exit before a future open returns to the overview.
    if (next) { setDetail(false); setResources(resourcesOnly); }
    setOpen(next);
  }
  return <Dialog open={open} onOpenChange={change}>
    <DialogTrigger aria-label={resourcesOnly ? title : '服务器管理'} title={resourcesOnly ? title : '服务器管理'} className={resourcesOnly
      ? 'inline-flex min-h-10 items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent' : compact
      ? 'flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-muted'
      : 'mb-1 flex h-10 w-full items-center gap-3 rounded-lg px-2 text-sm hover:bg-accent'}>
      <Activity size={18} aria-hidden="true" className="text-muted-foreground" />
      {!compact && (resourcesOnly ? title : '服务器管理')}
    </DialogTrigger>
    <DialogContent aria-label={title} wrapperClassName="z-[200]" className={'flex flex-col gap-0 overflow-hidden bg-background p-0 ' +
      (resources ? 'h-[min(92dvh,820px)] w-[96vw] max-w-xl' : detail ? 'h-[100dvh] w-screen max-w-none rounded-none sm:h-[96dvh] sm:w-[97vw] sm:max-w-none' : 'max-h-[94dvh] w-[94vw] max-w-lg')}>
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        {(detail || (resources && !resourcesOnly)) && <button type="button" aria-label="返回概览" onClick={() => { setDetail(false); setResources(false); }} className="rounded-lg p-2 hover:bg-muted"><ArrowLeft size={20} /></button>}
        <DialogTitle className="not-sr-only flex-1 pl-1 text-base">{detail ? 'Cockpit' : title}</DialogTitle>
        <button type="button" aria-label={resources ? t('resourceCenter.close') : '关闭服务器管理'} className="rounded-lg p-2 hover:bg-muted" onClick={() => change(false)}><X size={20} /></button>
      </div>
      {resources ? <ResourceCenter /> : <Dashboard detail={detail} showDetails={() => setDetail(true)} showResources={() => setResources(true)} />}
    </DialogContent>
  </Dialog>;
}
