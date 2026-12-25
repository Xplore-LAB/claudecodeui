import { Download, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readWorkspaceDownload, saveWorkspaceFileOnAndroid, startBrowserDownload } from '@/shared/api';

type WorkspaceFileDownloadButtonProps = {
  projectId: string;
  filePath: string;
};

type DownloadProgress = {
  received: number;
  total: number | undefined;
  bytesPerSecond: number;
};

type DownloadState =
  | { phase: 'idle' | 'saved' | 'native-picker' | 'native-outdated' | 'preparing' | 'browser' }
  | { phase: 'failed'; status?: number; local?: boolean; browser?: boolean }
  | ({ phase: 'downloading' } & DownloadProgress)
  | { phase: 'ready'; url: string };

function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? Math.round(bytes) : bytes.toFixed(1)} ${units[unit]}`;
}

function trackDownloadStream(response: Response, signal: AbortSignal, update: (progress: DownloadProgress) => void) {
  if (!response.body || typeof TransformStream === 'undefined') return undefined;

  const encoding = response.headers.get('content-encoding');
  // Fetch yields decoded bytes, so an encoded response's length is not comparable.
  const length = Number(response.headers.get('X-CloudCLI-File-Size')
    ?? ((!encoding || encoding === 'identity') ? response.headers.get('content-length') : null));
  const total = Number.isSafeInteger(length) && length > 0 ? length : undefined;
  let received = 0;
  let previousReceived = 0;
  let previousTime = performance.now();
  const body = response.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      controller.enqueue(chunk);
    },
  }), { signal });

  update({ received, total, bytesPerSecond: 0 });
  const timer = window.setInterval(() => {
    if (signal.aborted) return;
    const now = performance.now();
    const bytesPerSecond = (received - previousReceived) * 1000 / Math.max(1, now - previousTime);
    update({ received, total: total && received <= total ? total : undefined, bytesPerSecond });
    previousReceived = received;
    previousTime = now;
  }, 500);
  return { body, stop: () => window.clearInterval(timer) };
}

async function chooseLocalFile(filename: string): Promise<FileSystemFileHandle | undefined> {
  const { showSaveFilePicker } = window as Window & {
    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
  };
  try {
    // The browser must receive the click before any network work can consume it.
    return await showSaveFilePicker?.call(window, { suggestedName: filename });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'SecurityError') return undefined;
    throw error;
  }
}

/** Used by chat, the paper library and the code editor to save the original bytes of a workspace file. */
export function WorkspaceFileDownloadButton({ projectId, filePath }: WorkspaceFileDownloadButtonProps) {
  const { t } = useTranslation('common');
  // Show live transfer progress and keep a real save link when a browser has no save picker.
  const [state, setState] = useState<DownloadState>({ phase: 'idle' });
  // A retry can start before the response length or progress are known.
  const [retry, setRetry] = useState(0);
  const activeRequest = useRef<AbortController | null>(null);
  const fallbackUrl = state.phase === 'ready' ? state.url : null;
  const filename = filePath.split(/[\\/]/).pop() || 'file';
  const downloading = state.phase === 'downloading';
  const busy = downloading || state.phase === 'preparing';
  const offerBrowser = !/CloudCLIAndroid\//.test(navigator.userAgent)
    && (/\.(?:zip|tar|gz|tgz|bz2|xz|zst|7z|rar)$/i.test(filename)
      || ['failed', 'preparing', 'browser'].includes(state.phase));
  const label = t(offerBrowser ? 'buttons.pageDownload' : 'buttons.download');

  useEffect(() => () => activeRequest.current?.abort(), []);
  useEffect(() => () => {
    if (fallbackUrl) URL.revokeObjectURL(fallbackUrl);
  }, [fallbackUrl]);

  const download = async (browser = false) => {
    if (activeRequest.current) return;
    const native = saveWorkspaceFileOnAndroid(projectId, filePath);
    if (native) {
      setState({ phase: native === 'started' ? 'native-picker' : native === 'unsupported' ? 'native-outdated' : 'failed' });
      return;
    }
    const request = new AbortController();
    activeRequest.current = request;
    setRetry(0);
    setState(browser ? { phase: 'preparing' } : { phase: 'downloading', received: 0, total: undefined, bytesPerSecond: 0 });
    let stopReporting: (() => void) | undefined;
    try {
      if (browser) {
        await startBrowserDownload(projectId, filePath, request.signal);
        if (!request.signal.aborted) setState({ phase: 'browser' });
        return;
      }
      const localFile = await chooseLocalFile(filename);
      if (request.signal.aborted) return;
      const response = await readWorkspaceDownload(projectId, filePath, request.signal, setRetry);
      if (request.signal.aborted) return;
      if (!response.ok) throw new Error('Unable to read workspace file');
      const transfer = trackDownloadStream(response, request.signal, (progress) => {
        setState({ phase: 'downloading', ...progress });
      });
      stopReporting = transfer?.stop;
      if (localFile && transfer) {
        await transfer.body.pipeTo(await localFile.createWritable(), { signal: request.signal });
        setState({ phase: 'saved' });
        return;
      }
      const blob = await (transfer ? new Response(transfer.body) : response).blob();
      if (request.signal.aborted) return;
      if (localFile) {
        const file = await localFile.createWritable();
        await file.write(blob);
        await file.close();
        setState({ phase: 'saved' });
      } else {
        // A visible anchor gives browsers a fresh user gesture once the bytes are ready.
        const url = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
        setState({ phase: 'ready', url });
      }
    } catch (error) {
      if (request.signal.aborted) return;
      request.abort();
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
      setState(error instanceof DOMException && error.name === 'AbortError'
        ? { phase: 'idle' }
        : { phase: 'failed', status, browser, local: !browser && error instanceof DOMException });
    } finally {
      stopReporting?.();
      activeRequest.current = null;
    }
  };

  const actionClass = 'inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';
  if (fallbackUrl) {
    return (
      <a href={fallbackUrl} download={filename} className={actionClass} aria-label={t('buttons.saveFileToDevice', { name: filename })}>
        <Download className="h-3.5 w-3.5" aria-hidden />
        {t('buttons.saveToDevice')}
      </a>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
      {offerBrowser && (
        <button
          type="button"
          onClick={() => void download(true)}
          disabled={busy}
          aria-busy={state.phase === 'preparing'}
          aria-label={`${t('buttons.browserDownload')} ${filename}`}
          className={actionClass}
        >
          {state.phase === 'preparing' ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
          {t('buttons.browserDownload')}
        </button>
      )}
      <button
        type="button"
        onClick={() => void download()}
        disabled={busy}
        aria-busy={downloading}
        aria-label={`${label} ${filename}`}
        className={actionClass}
      >
        {downloading ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
        {label}
      </button>
      {state.phase === 'downloading' && (
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          <progress
            className="h-1.5 w-12 accent-primary"
            aria-label={label}
            max={state.total}
            value={state.total ? Math.min(state.received, state.total) : undefined}
          />
          {state.total ? `${Math.min(100, Math.floor(100 * state.received / state.total))}%` : formatBytes(state.received)}
          <span aria-hidden>·</span>
          <span>{t('buttons.downloadSpeed')} {formatBytes(state.bytesPerSecond)}/s</span>
          {retry > 0 && <span role="status">{t('buttons.downloadRetry', { attempt: retry })}</span>}
        </span>
      )}
      {state.phase === 'browser' && <span role="status" className="text-xs text-muted-foreground">{t('buttons.browserDownloadStatus')}</span>}
      {state.phase === 'saved' && <span role="status" className="text-xs text-muted-foreground">{t('buttons.savedToDevice')}</span>}
      {state.phase === 'native-picker' && <span role="status" className="text-xs text-muted-foreground">{t('buttons.devicePickerOpened')}</span>}
      {state.phase === 'native-outdated' && <span role="alert" className="text-xs text-destructive">{t('buttons.downloadAndroidUpgrade')}</span>}
      {state.phase === 'failed' && (
        <span role="alert" className="text-xs text-destructive">
          {state.browser ? t('buttons.browserDownloadFailed', { status: state.status ? ` (HTTP ${state.status})` : '' })
            : state.local ? t('buttons.downloadWriteError')
            : state.status === 412 || state.status === 416 ? t('buttons.downloadChanged')
            : state.status === 0 ? t('buttons.downloadInterrupted')
            : state.status ? t('buttons.downloadHttpError', { status: state.status })
            : !offerBrowser ? t('buttons.deviceDownloadFailed')
            : t('buttons.downloadFailed')}
        </span>
      )}
    </span>
  );
}
