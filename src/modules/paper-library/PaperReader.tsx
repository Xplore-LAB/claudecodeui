import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { Document, pdfjs } from 'react-pdf';
import { useTranslation } from 'react-i18next';
import 'react-pdf/dist/Page/TextLayer.css';

import type { PaperEvidence, PaperEvidenceNote, PaperEvidenceSource } from '@/shared/types';
import { api } from '@/shared/api';
import { deliverPaperExport } from '@/modules/paper-library/utils/evidenceExport';
import { PaperReviewLauncher } from '@/modules/paper-library/PaperReview';
import { PaperNotes } from '@/modules/paper-library/PaperNotes';
import { PaperPage } from '@/modules/paper-library/PaperPage';
import { pdfWorkerUrl } from '@/modules/paper-library/pdfWorker';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDF_OPTIONS = { isEvalSupported: false };
const MOBILE_PDF_OPTIONS = { ...PDF_OPTIONS, isOffscreenCanvasSupported: false, canvasMaxAreaInBytes: 8 * 1024 * 1024 };
const MOBILE_CITATION_OPTIONS = { ...MOBILE_PDF_OPTIONS, disableAutoFetch: true, disableStream: true };
const CITATION_OPTIONS = { ...PDF_OPTIONS, disableAutoFetch: true, disableStream: true };
const CONTROL = 'inline-flex h-9 min-w-9 items-center justify-center rounded-md px-2 hover:bg-muted disabled:opacity-40';

// Used by the paper library and workspace citations to render a PDF in place.
export default function PaperReader({ file, initialPage = 1, onViewedPage, onVisiblePage, quote, region, title, onAsk, source, onDraft, reference, exportProjectId }: { file: File | { url: string; httpHeaders: Record<string, string> }; initialPage?: number; onVisiblePage?: (page?: number) => void; onViewedPage?: (page: number, total: number) => void; quote?: string; region?: string; title?: string; reference?: string; exportProjectId?: string; source?: PaperEvidenceSource; onDraft?: (prompt: string) => boolean; onAsk?: (note: PaperEvidenceNote, question: string) => boolean }) {
  const { t } = useTranslation();
  const constrainedRenderer = /CloudCLIAndroid\//.test(navigator.userAgent);
  const documentOptions = file instanceof File
    ? (constrainedRenderer ? MOBILE_PDF_OPTIONS : PDF_OPTIONS)
    : (constrainedRenderer ? MOBILE_CITATION_OPTIONS : CITATION_OPTIONS);
  const viewport = useRef<HTMLDivElement>(null);
  // Measure the scroll viewport rather than the canvas, which can exceed it when zoomed.
  const [width, setWidth] = useState(0);
  // Keep one PDF page mounted to bound memory consumption on phones.
  const [page, setPage] = useState(initialPage);
  // Page navigation becomes available once the document reports its page count.
  const [total, setTotal] = useState(0);
  // Zoom is relative to the automatically fitted page width.
  const [zoom, setZoom] = useState(1);
  // Separate notes for different PDF editions even when they share a title.
  const [edition, setEdition] = useState<string>();
  // Hold the captured source until the user saves or cancels its note.
  const [draft, setDraft] = useState<PaperEvidence>();
  // Save a reopened note's destination separately from the chat's initial anchor.
  const [noteAnchor, setNoteAnchor] = useState<PaperEvidence>();

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const resize = new ResizeObserver(() => setWidth(element.clientWidth));
    resize.observe(element);
    setWidth(element.clientWidth);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    viewport.current?.scrollTo({ top: 0, left: 0 });
  }, [page]);

  useEffect(() => {
    if (!total || page < 1 || page > total) return;
    onVisiblePage?.(page);
    onViewedPage?.(page, total);
  }, [page, total, onViewedPage, onVisiblePage]);

  const anchor = noteAnchor ?? { page: initialPage, quote, region };
  const pageAnchor = page === anchor.page ? anchor : undefined;
  const captureEvidence = edition ? (evidence: PaperEvidence) => {
    setDraft(evidence);
    setNoteAnchor(evidence);
  } : undefined;
  async function exportPdf(notes: PaperEvidenceNote[]) {
    let original: Blob;
    if (file instanceof File) {
      original = file;
    } else {
      if (!source) throw new Error('Missing PDF source');
      const response = await api.readFileBlob(source.projectId, source.path);
      if (!response.ok) throw new Error('PDF unavailable');
      original = await response.blob();
      const task = pdfjs.getDocument({ data: new Uint8Array(await original.arrayBuffer()), isEvalSupported: false });
      try {
        const pdf = await task.promise;
        if (JSON.stringify(pdf.fingerprints) !== edition) throw new Error('PDF edition changed');
      } finally { await task.destroy(); }
    }
    const payload = notes.filter((note) => note.region).map((note) => ({
      page: note.page,
      region: note.region!.split(',').map(Number),
      comment: note.quote ? note.quote + '\n\n' + note.comment : note.comment,
      author: t(note.review === 'pending' ? 'papers.agentDraft' : note.review === 'verified' ? 'papers.agentVerified' : 'papers.humanNote'),
    }));
    if (!payload.length) throw new Error('Missing note location');
    const result = await api.exportAnnotatedPaper(original, payload);
    if (!result.ok) throw new Error('PDF export failed');
    const name = (title ?? (file instanceof File ? file.name : 'paper.pdf')).replace(/\.pdf$/i, '');
    await deliverPaperExport(await result.blob(), name + '-annotated.pdf', source?.projectId ?? exportProjectId);
  }

  const fitWidth = Math.max(1, Math.min(width - 24, 900));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {edition && <PaperNotes key={edition} edition={edition} reference={reference} exportProjectId={source?.projectId ?? exportProjectId} onExportPdf={exportPdf} title={title ?? (file instanceof File ? file.name : '')}
        draft={draft} source={source} onAsk={onAsk} onCancel={() => setDraft(undefined)} onNavigate={(evidence) => {
          setPage(evidence.page);
          setNoteAnchor(evidence);
        }} />}
      {edition && source && onDraft && <PaperReviewLauncher source={source} edition={edition} appendDraft={onDraft} />}
      <div ref={viewport} className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/50">
        <div className="mx-auto w-max min-w-full p-3">
          <Document
            file={file}
            options={documentOptions}
            loading={<p className="text-center text-sm text-muted-foreground">{t('papers.loadingPdf')}</p>}
            error={<p role="alert" className="text-center text-sm text-destructive">{t('papers.previewError')}</p>}
            onLoadSuccess={({ numPages, fingerprints }) => {
              setPage(Math.min(initialPage, numPages));
              setTotal(numPages);
              setEdition(fingerprints[0] ? JSON.stringify(fingerprints) : undefined);
            }}
          >
            {total > 0 && initialPage > total && (quote || region) && (
              <p role="status" className="text-sm text-muted-foreground">{t('papers.anchorNotFound')}</p>
            )}
            {width > 0 && total > 0 && (
              <PaperPage key={page} page={page} quote={pageAnchor?.quote} region={pageAnchor?.region} onCapture={captureEvidence} pixelRatio={constrainedRenderer ? 1 : Math.min(window.devicePixelRatio || 1, 2)} width={Math.round(fitWidth * zoom)} viewportWidth={Math.max(1, width - 24)} />
            )}
          </Document>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-1 border-t border-border bg-background px-2 py-1.5 text-sm">
        <button type="button" className={CONTROL} aria-label={t('papers.previousPage')} disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
        <form className="flex items-center gap-1 text-xs tabular-nums" onSubmit={event => {
          event.preventDefault();
          const field = event.currentTarget.elements.namedItem('page') as HTMLInputElement;
          const next = Number(field.value);
          if (!total || !field.value.trim() || !Number.isInteger(next)) return;
          const destination = Math.min(total, Math.max(1, next));
          field.value = String(destination);
          setPage(destination);
        }}>
          <input key={page} name="page" type="text" inputMode="numeric" enterKeyHint="go" pattern="[0-9]*" maxLength={9}
            disabled={!total} aria-label={t('papers.goToPage')} defaultValue={page}
            className="h-9 w-10 rounded-lg border bg-muted/40 text-center text-sm" />
          <span aria-hidden>/ {total || '–'}</span>
          <span aria-live="polite" className="sr-only">{page} / {total}</span>
        </form>
        <button type="button" className={CONTROL} aria-label={t('papers.nextPage')} disabled={page >= total} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
        <span aria-hidden="true" className="mx-1 h-5 border-l border-border" />
        <button type="button" className={CONTROL} aria-label={t('papers.zoomOut')} disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.25)}><Minus size={16} /></button>
        <button type="button" className={CONTROL} onClick={() => setZoom(1)}>{t('papers.fitWidth')}</button>
        <button type="button" className={CONTROL} aria-label={t('papers.zoomIn')} disabled={zoom >= 2.5} onClick={() => setZoom(zoom + 0.25)}><Plus size={16} /></button>
      </div>
    </div>
  );
}
