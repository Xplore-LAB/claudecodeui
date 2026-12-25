import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, PanelLeft, Play, Minimize } from 'lucide-react';
import { Document, Page, pdfjs } from 'react-pdf';
import { useTranslation } from 'react-i18next';

import { pdfWorkerUrl } from '@/modules/paper-library';
import { api } from '@/shared/api';
import { cn } from '@/shared/utils';
import '@/modules/code-editor/CodeEditorPresentationPreview.css';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_OPTIONS = { isEvalSupported: false, isOffscreenCanvasSupported: false };
const CONTROL = 'inline-flex size-10 items-center justify-center rounded-md hover:bg-muted disabled:opacity-40';

/** Used by the file sidebar to read and present slides derived from a workspace PPTX. */
export default function CodeEditorPresentationPreview({ projectId, filePath }: { projectId: string; filePath: string }) {
  const { t } = useTranslation('codeEditor');
  // The measurement starts when the PDF document mounts its slide canvas.
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const currentThumbnail = useRef<HTMLButtonElement>(null);
  // Keep the converted bytes for the lifetime of this open file.
  const [file, setFile] = useState<File>();
  // The conversion or the PDF renderer can fail independently.
  const [failed, setFailed] = useState(false);
  // Only the current slide is mounted to bound rendering work.
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  // Decks have one slide size. Use its ratio to fit the entire slide.
  const [ratio, setRatio] = useState(16 / 9);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Present expands the same viewer and preserves the current slide.
  const [presenting, setPresenting] = useState(false);
  // The thumbnail strip can be hidden to make more room for the current slide.
  const [showThumbnails, setShowThumbnails] = useState(true);

  useEffect(() => {
    const request = new AbortController();
    void api.readPresentationPreview(projectId, filePath, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok || !response.headers.get('content-type')?.startsWith('application/pdf')) {
          throw new Error('Slide conversion did not return PDF');
        }
        const bytes = await response.blob();
        if (!request.signal.aborted) setFile(new File([bytes], 'slides.pdf', { type: 'application/pdf' }));
      })
      .catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [projectId, filePath]);

  useEffect(() => {
    const element = viewport;
    if (!element) return;
    const resize = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();
    return () => observer.disconnect();
  }, [viewport]);

  useEffect(() => {
    if (!presenting && showThumbnails) currentThumbnail.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [page, presenting, showThumbnails]);

  const changePage = (direction: number) => setPage((value) => Math.max(1, Math.min(total || 1, value + direction)));
  const width = Math.floor(Math.min((size.height - 16) * ratio, size.width - 16));
  const presentationLabel = t(presenting ? 'presentation.exit' : 'presentation.play');

  const zoomLabel = t('presentation.thumbnails', 'Slide thumbnails');
  const showSlide = (number: number) => t('presentation.slideNumber', { defaultValue: 'Slide {{number}}', number });

  return (
    <div ref={stage} tabIndex={-1} className={cn(
      'ppt-preview flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none',
      presenting && 'fixed inset-0 z-[10000]',
    )} onKeyDown={(event) => {
      if (event.key === 'Escape' && presenting) {
        event.stopPropagation();
        setPresenting(false);
        return;
      }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        changePage(event.key === 'ArrowRight' ? 1 : -1);
      }
    }}>
      {failed ? <p className="grid flex-1 place-items-center p-4 text-center text-sm" role="alert">{t('presentation.failed')}</p>
        : !file ? <p className="grid flex-1 place-items-center p-4 text-sm" role="status">{t('presentation.loading')}</p>
          : <Document file={file} options={PDF_OPTIONS} onLoadError={() => setFailed(true)}
              className="ppt-preview-document min-h-0 flex-1"
              loading={<p className="p-4 text-sm" role="status">{t('presentation.loading')}</p>}
              onLoadSuccess={async (document) => {
                try {
                  const slide = await document.getPage(1);
                  const dimensions = slide.getViewport({ scale: 1 });
                  setRatio(dimensions.width / dimensions.height);
                  setTotal(document.numPages);
                } catch {
                  setFailed(true);
                }
              }}>
              {total > 0 && !presenting && showThumbnails && (
                <nav className="ppt-preview-thumbnails" aria-label={zoomLabel}>
                  {Array.from({ length: total }, (_, index) => {
                    const number = index + 1;
                    const selected = number === page;
                    return <button ref={selected ? currentThumbnail : undefined} key={number} type="button"
                      className="ppt-preview-thumbnail" aria-current={selected ? 'page' : undefined}
                      aria-label={showSlide(number)} onClick={() => setPage(number)}>
                      <span className="ppt-preview-miniature" style={{ aspectRatio: ratio }} aria-hidden="true">
                        {Math.abs(number - page) <= 4 && (
                          <Page pageNumber={number} width={92} devicePixelRatio={1}
                            renderTextLayer={false} renderAnnotationLayer={false} loading={null} />
                        )}
                      </span>
                      <span className="tabular-nums">{number}</span>
                    </button>;
                  })}
                </nav>
              )}
              <div ref={setViewport} className="ppt-preview-stage grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden">
                {width > 0 && total > 0 && <Page className="ppt-preview-page" pageNumber={page}
                  width={Math.min(width, 1920)} devicePixelRatio={1.5}
                  renderTextLayer={false} renderAnnotationLayer={false} onRenderError={() => setFailed(true)} />}
              </div>
            </Document>}
      {total > 0 && !failed && <div className="ppt-preview-controls">
        {!presenting && <button className={CONTROL} type="button" title={zoomLabel} aria-label={zoomLabel}
          aria-pressed={showThumbnails} onClick={() => setShowThumbnails((value) => !value)}><PanelLeft size={18} /></button>}
        <div className="flex items-center gap-0.5">
          <button className={CONTROL} type="button" disabled={page <= 1} onClick={() => changePage(-1)}
            aria-label={t('presentation.previous')}><ChevronLeft size={18} /></button>
          <span className="min-w-10 text-center text-xs font-semibold tabular-nums" aria-live="polite">{page} / {total}</span>
          <button className={CONTROL} type="button" disabled={page >= total} onClick={() => changePage(1)}
            aria-label={t('presentation.next')}><ChevronRight size={18} /></button>
        </div>
        <button className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
          type="button" aria-label={presentationLabel} onClick={() => {
            setPresenting((value) => !value);
            stage.current?.focus();
          }}>{presenting ? <Minimize size={15} /> : <Play size={15} />}<span>{presentationLabel}</span></button>
      </div>}
    </div>
  );
}
