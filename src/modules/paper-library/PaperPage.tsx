import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Page } from 'react-pdf';
import type { PDFPageProxy } from 'pdfjs-dist';
import { useTranslation } from 'react-i18next';

import type { PaperEvidence } from '@/shared/types';
import { findPdfQuote } from '@/modules/paper-library/utils/pdfAnchors';

type Area = { left: number; top: number; width: number; height: number };
type Note = { text: string; areas: Area[] };

function pageRegion(value?: string): Area[] {
  if (!value) return [];
  const parts = value.split(',');
  if (parts.length !== 4 || parts.some((part) => !part.trim())) return [];
  const [left, top, width, height] = parts.map(Number);
  if (![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0
    || width <= 0 || height <= 0 || left + width > 1.000001 || top + height > 1.000001) return [];
  return [{ left, top, width, height }];
}

function relativeArea(frame: DOMRect, x1: number, y1: number, x2: number, y2: number): Area {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const left = clamp((Math.min(x1, x2) - frame.left) / frame.width);
  const top = clamp((Math.min(y1, y2) - frame.top) / frame.height);
  return { left, top,
    width: clamp((Math.max(x1, x2) - frame.left) / frame.width) - left,
    height: clamp((Math.max(y1, y2) - frame.top) / frame.height) - top };
}

function evidenceRegion(area: Area) {
  return [area.left, area.top, area.width, area.height].map((value) => value.toFixed(6)).join(',');
}

function boxStyle({ left, top, width, height }: Area): CSSProperties {
  return { left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` };
}

async function readNotes(pdfPage: PDFPageProxy): Promise<Note[]> {
  const viewport = pdfPage.getViewport({ scale: 1 });
  const annotations = await pdfPage.getAnnotations({ intent: 'display' });
  const notes = new Map<string, { highlights: Area[]; comments: Area[] }>();
  for (const annotation of annotations) {
    const text = annotation.contentsObj?.str?.trim();
    if (!text || !annotation.subtype || ['Link', 'Widget', 'Popup'].includes(annotation.subtype)) continue;
    const note = notes.get(text) ?? { highlights: [], comments: [] };
    notes.set(text, note);
    const target = annotation.subtype === 'Text' ? note.comments : note.highlights;
    const quads = annotation.quadPoints as ArrayLike<number> | undefined;
    const rects: number[][] = [];
    if (quads?.length && quads.length % 8 === 0) {
      for (let i = 0; i < quads.length; i += 8) {
        const xs = [quads[i], quads[i + 2], quads[i + 4], quads[i + 6]];
        const ys = [quads[i + 1], quads[i + 3], quads[i + 5], quads[i + 7]];
        rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
    } else if (annotation.rect?.length === 4) {
      rects.push(annotation.rect);
    }
    for (const rect of rects) {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(rect);
      if (![x1, x2, y1, y2].every(Number.isFinite) || x1 === x2 || y1 === y2) continue;
      target.push({
        left: Math.min(x1, x2) / viewport.width, top: Math.min(y1, y2) / viewport.height,
        width: Math.abs(x2 - x1) / viewport.width, height: Math.abs(y2 - y1) / viewport.height,
      });
    }
  }
  return Array.from(notes, ([text, { highlights, comments }]) => ({
    text, areas: highlights.length ? highlights : comments,
  }));
}

/** Used by PaperReader to render and navigate annotations and citation anchors for one page. */
export function PaperPage({ page, width, viewportWidth, quote, region, onCapture, pixelRatio }: {
  page: number; width: number; viewportWidth: number; pixelRatio: number; quote?: string; region?: string; onCapture?: (evidence: PaperEvidence) => void;
}) {
  const { t } = useTranslation();
  const frame = useRef<HTMLDivElement>(null);
  const citationStart = useRef<HTMLDivElement>(null);
  const notesList = useRef<HTMLDetailsElement>(null);
  const firstMarkers = useRef(new Map<number, HTMLButtonElement>());
  // A page owns its own extracted annotations and selection.
  const [notes, setNotes] = useState<Note[]>([]);
  // An undefined result means the text layer is still loading.
  const [quoteAreas, setQuoteAreas] = useState<Area[]>();
  // The selected entry is highlighted in both the note list and the page.
  const [selected, setSelected] = useState<number>();
  // Enable drawing only on explicit request so ordinary swipes keep scrolling.
  const [drawing, setDrawing] = useState(false);
  // Display the region while a pointer is dragging.
  const [draftArea, setDraftArea] = useState<Area>();
  const dragStart = useRef<{ x: number; y: number } | undefined>(undefined);
  const active = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const loadNotes = useCallback((pdfPage: PDFPageProxy) => {
    void readNotes(pdfPage).then((result) => {
      if (active.current) setNotes(result);
    }).catch(() => { if (active.current) setNotes([]); });
  }, []);

  const locateQuote = useCallback(() => {
    if (!quote) return;
    const layer = frame.current?.querySelector('.textLayer');
    if (!layer) { setQuoteAreas([]); return; }
    const box = layer.getBoundingClientRect();
    setQuoteAreas(box.width && box.height ? findPdfQuote(layer, quote).map((rect) => ({
      left: (rect.left - box.left) / box.width,
      top: (rect.top - box.top) / box.height,
      width: rect.width / box.width,
      height: rect.height / box.height,
    })) : []);
  }, [quote]);

  const failQuote = useCallback(() => { if (quote) setQuoteAreas([]); }, [quote]);
  const citation = region ? pageRegion(region) : quoteAreas;
  const found = Boolean(citation?.length);

  useEffect(() => {
    if (!found) return;
    const frame = requestAnimationFrame(() => citationStart.current?.scrollIntoView({ block: 'center', inline: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [found, quote, region]);

  function captureText() {
    const selection = window.getSelection();
    const box = frame.current?.getBoundingClientRect();
    const text = selection?.toString().trim();
    if (!selection?.rangeCount || !box?.width || !box.height || !text) return;
    const range = selection.getRangeAt(0);
    if (!frame.current?.querySelector('.textLayer')?.contains(range.commonAncestorContainer)) return;
    const firstLine = Array.from(range.getClientRects()).find((rect) => rect.width > 0 && rect.height > 0);
    if (!firstLine) return;
    onCapture?.({ page, quote: text.slice(0, 4000), region: evidenceRegion(relativeArea(box,
      firstLine.left, firstLine.top, firstLine.right, firstLine.bottom)) });
    selection.removeAllRanges();
  }

  return <>
    {onCapture && (
      <div className="sticky left-0 mb-2 flex flex-wrap gap-2 text-sm" style={{ width: viewportWidth }}>
        <button type="button" className="rounded border border-border bg-background px-2 py-1"
          onPointerDown={(event) => event.preventDefault()} onClick={captureText}>{t('papers.captureText')}</button>
        <button type="button" className="rounded border border-border bg-background px-2 py-1"
          aria-pressed={drawing} onClick={() => { setDrawing(!drawing); setDraftArea(undefined); dragStart.current = undefined; }}>
          {t(drawing ? 'buttons.cancel' : 'papers.captureRegion')}
        </button>
        {drawing && <span className="self-center text-muted-foreground">{t('papers.drawRegion')}</span>}
      </div>
    )}
    {(quote || region) && citation?.length === 0 && (
      <p role="status" className="mb-2 text-sm text-muted-foreground">{t('papers.anchorNotFound')}</p>
    )}
    {notes.length > 0 && (
      <details ref={notesList} className="sticky left-0 mb-3 max-w-full rounded-md border border-border bg-background p-2" style={{ width: viewportWidth }}>
        <summary className="cursor-pointer text-sm font-medium">{t('papers.pageComments', { count: notes.length })}</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm">
          {notes.map(({ text, areas }, index) => (
            <li key={text} className={selected === index ? 'rounded bg-accent' : undefined}>
              {areas.length ? (
                <button type="button" className="w-full whitespace-pre-wrap break-words p-1 text-left hover:underline" onClick={() => {
                  setSelected(index);
                  firstMarkers.current.get(index)?.scrollIntoView({ block: 'center', inline: 'nearest' });
                }}>{text}</button>
              ) : <span className="whitespace-pre-wrap break-words">{text}</span>}
            </li>
          ))}
        </ol>
      </details>
    )}
    <div ref={frame} className="relative mx-auto w-fit">
      <Page pageNumber={page} width={width} devicePixelRatio={pixelRatio}
        className="shadow-sm" renderAnnotationLayer={false}
        onLoadSuccess={loadNotes} onRenderTextLayerSuccess={locateQuote} onRenderTextLayerError={failQuote}
        error={<p role="alert" className="text-center text-sm text-destructive">{t('papers.previewError')}</p>} />
      <div className="pointer-events-none absolute inset-0 z-10">
        {citation?.map((area, index) => <div key={index} ref={index === 0 ? citationStart : undefined}
          className="absolute rounded-sm border border-amber-600 bg-amber-300/45" style={boxStyle(area)} />)}
        {notes.map(({ text, areas }, index) => areas.map((area, areaIndex) => (
          <button key={`${index}:${areaIndex}`} type="button" aria-label={text}
            ref={areaIndex === 0 ? (element) => {
              if (element) firstMarkers.current.set(index, element);
              else firstMarkers.current.delete(index);
            } : undefined}
            className={`pointer-events-auto absolute rounded-sm hover:ring-2 hover:ring-blue-500 focus-visible:ring-2 focus-visible:ring-blue-500 ${selected === index ? 'bg-blue-400/25 ring-2 ring-blue-500' : 'border-b border-blue-500/70'}`}
            style={boxStyle(area)}
            onClick={() => {
              setSelected(index);
              if (notesList.current) {
                notesList.current.open = true;
                notesList.current.querySelectorAll('li')[index]?.scrollIntoView({ block: 'nearest' });
              }
            }} />
        )))}
      </div>
      {drawing && (
        <div className="absolute inset-0 z-20 touch-none select-none cursor-crosshair bg-sky-400/10"
          onPointerDown={(event) => {
            if (!event.isPrimary) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            dragStart.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerMove={(event) => {
            const start = dragStart.current;
            if (!event.isPrimary || !start) return;
            setDraftArea(relativeArea(event.currentTarget.getBoundingClientRect(), start.x, start.y, event.clientX, event.clientY));
          }}
          onPointerUp={(event) => {
            const start = dragStart.current;
            if (!event.isPrimary || !start) return;
            dragStart.current = undefined;
            const area = relativeArea(event.currentTarget.getBoundingClientRect(), start.x, start.y, event.clientX, event.clientY);
            setDraftArea(undefined);
            if (area.width >= 0.005 && area.height >= 0.005) {
              setDrawing(false);
              onCapture?.({ page, region: evidenceRegion(area) });
            }
          }}
          onPointerCancel={() => { dragStart.current = undefined; setDraftArea(undefined); }}>
          {draftArea && <div className="pointer-events-none absolute border-2 border-blue-600 bg-blue-400/30" style={boxStyle(draftArea)} />}
        </div>
      )}
    </div>
  </>;
}
