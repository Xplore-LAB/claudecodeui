import { useEffect, useRef, useState } from 'react';
import { ChevronsDown, ChevronsUp, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';

type PdfPage = { image: string; total: number; width: number; height: number };

function PdfSheet({ projectId, path, page, onLoad }: {
  projectId: string; path: string; page: number; onLoad: (data: PdfPage) => void;
}) {
  const { t } = useTranslation();
  // Each mounted sheet owns its image and releases it when scrolled away.
  const [image, setImage] = useState<string>();
  // Retry an individual sheet when its request fails.
  const [attempt, setAttempt] = useState(0);
  // Keep request failures local to the sheet.
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    void api.readWorkspacePdfPage(projectId, path, page, {}, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('PDF page unavailable');
        const data = await response.json() as PdfPage;
        if (request.signal.aborted) return;
        if (!data.image || !data.width || !data.height || !data.total) throw new Error('Invalid PDF page');
        setImage(data.image);
        onLoad(data);
      }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [projectId, path, page, attempt, onLoad]);

  return image
    ? <img draggable={false} className="h-full w-full object-contain" alt={t('papers.notePage', { page })} src={`data:image/png;base64,${image}`} />
    : <div className="grid h-full place-content-center text-center text-sm text-zinc-700">
      {failed ? <><span role="alert">{t('papers.previewError')}</span><button type="button" className="mt-2 underline" onClick={() => {
        setFailed(false);
        setAttempt((value) => value + 1);
      }}>{t('papers.reflowRetry')}</button></> : <span role="status">{t('papers.loadingPdf')}</span>}
    </div>;
}

/** Mobile PDF reader used by the code editor's file preview. */
export function CodeEditorContinuousPdf({ projectId, path }: { projectId: string; path: string }) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  // Measure the actual sidebar so slot sizes also adapt to orientation changes.
  const [width, setWidth] = useState(0);
  // The first page supplies the page count and the estimated slot aspect ratio.
  const [pdfInfo, setPdfInfo] = useState<{ total: number; ratio: number }>();
  // The visible page drives both navigation feedback and the rendering window.
  const [page, setPage] = useState(1);
  // Preserve the user's selected zoom while scrolling.
  const [zoom, setZoom] = useState(1);
  const pageWidth = Math.max(1, Math.min(width - 16, 900) * zoom);
  const slot = Math.max(160, Math.round(pageWidth * (pdfInfo?.ratio ?? 1.414))) + 10;
  const total = pdfInfo?.total ?? 1;
  const onLoad = useRef((data: PdfPage) => {
    setPdfInfo((current) => current ?? { total: data.total, ratio: data.height / data.width });
  }).current;

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    setWidth(element.clientWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const jump = (next: number) => {
    const destination = Math.max(1, Math.min(total, next));
    setPage(destination);
    viewport.current?.scrollTo({ top: (destination - 1) * slot });
  };
  const changeZoom = (next: number) => {
    const element = viewport.current;
    if (!element) return;
    const destination = page;
    setZoom(next);
    requestAnimationFrame(() => {
      const height = element.querySelector<HTMLElement>('[data-pdf-slot]')?.offsetHeight;
      if (height) element.scrollTo({ top: (destination - 1) * height });
    });
  };
  const first = Math.max(1, page - 1);
  const last = Math.min(total, page + 1);

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <form className="flex shrink-0 items-center justify-center gap-2 border-b border-border bg-background p-1.5 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem('page') as HTMLInputElement;
        const value = Number(field.value);
        if (!field.value.trim() || !Number.isSafeInteger(value)) return;
        field.value = String(Math.max(1, Math.min(total, value)));
        field.blur();
        jump(value);
      }}>
      <button type="button" className="grid size-9 place-items-center disabled:opacity-40" disabled={page === 1}
        aria-label={t('papers.notePage', { page: 1 })} onClick={() => jump(1)}><ChevronsUp size={18} /></button>
      <input key={page} name="page" inputMode="numeric" enterKeyHint="go" pattern="[0-9]*" defaultValue={page}
        aria-label={t('papers.goToPage')} title={t('papers.goToPage')} disabled={!pdfInfo}
        className="h-9 w-16 rounded-md border border-border bg-muted/30 text-center text-base tabular-nums" />
      <span className="tabular-nums">/ {pdfInfo?.total ?? '–'}</span>
      <button type="button" className="grid size-9 place-items-center disabled:opacity-40" disabled={page === total}
        aria-label={t('papers.notePage', { page: total })} onClick={() => jump(total)}><ChevronsDown size={18} /></button>
      <button type="button" className="grid size-9 place-items-center disabled:opacity-40" disabled={zoom <= 1}
        aria-label={t('papers.zoomOut')} onClick={() => changeZoom(zoom - 0.25)}><ZoomOut size={18} /></button>
      <button type="button" className="grid size-9 place-items-center disabled:opacity-40" disabled={zoom >= 2.5}
        aria-label={t('papers.zoomIn')} onClick={() => changeZoom(zoom + 0.25)}><ZoomIn size={18} /></button>
    </form>
    <div ref={viewport} className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/60 [overflow-anchor:none]"
      onScroll={(event) => setPage(Math.min(total, Math.floor((event.currentTarget.scrollTop + 8) / slot) + 1))}>
      <div className="relative mx-auto" style={{ width: pageWidth + 16, height: total * slot + Math.max(0, (viewport.current?.clientHeight ?? 0) - slot) }}>
        {width > 0 && Array.from({ length: last - first + 1 }, (_, index) => first + index).map((number) => (
          <div key={number} data-pdf-slot className="absolute inset-x-2 box-border pb-2.5 pt-1" style={{ top: (number - 1) * slot, height: slot }}>
            <div className="h-full bg-white shadow-sm"><PdfSheet projectId={projectId} path={path} page={number} onLoad={onLoad} /></div>
          </div>
        ))}
      </div>
    </div>
  </div>;
}
