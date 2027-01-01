import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Bookmark, BookmarkCheck, ChevronLeft, ChevronRight, Crosshair, LoaderCircle, Minus, PanelRight, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { WorkspaceCitationPanel } from '@/modules/paper-library/WorkspaceCitationPanel';
import { accessLibrary } from '@/modules/paper-library/libraryStore';
import { WorkspaceFileDownloadButton } from '@/shared/ui/WorkspaceFileDownloadButton';
import { api } from '@/shared/api';
import { WorkspaceFileRefreshButton } from '@/shared/ui/WorkspaceFileRefreshButton';
import type { PaperEvidence, PaperLibraryEntry } from '@/shared/types';
import '@/modules/paper-library/WorkspacePaperPreview.css';

type Preview = {
  page: number;
  total: number;
  image: string;
  width: number;
  height: number;
  comments: string[];
  areas: number[][];
  excerpt?: string;
  fingerprints?: [string, string | null];
};

function parseRegion(value?: string): number[][] {
  if (!value) return [];
  const parts = value.split(',');
  if (parts.length !== 4 || parts.some((part) => !part.trim())) return [];
  const [left, top, width, height] = parts.map(Number);
  return [left, top, width, height].every(Number.isFinite) && left >= 0 && top >= 0
    && width > 0 && height > 0 && left + width <= 1.000001 && top + height <= 1.000001
    ? [[left, top, width, height]] : [];
}

function boundAreas(areas: number[][]): string | undefined {
  if (!areas.length) return undefined;
  const left = Math.min(...areas.map(([x]) => x));
  const top = Math.min(...areas.map(([, y]) => y));
  const right = Math.max(...areas.map(([x, , w]) => x + w));
  const bottom = Math.max(...areas.map(([, y, , h]) => y + h));
  return [left, top, right - left, bottom - top].map((value) => value.toFixed(6)).join(',');
}

const CONTROL = 'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-40';

/** Displays one workspace PDF page with a responsive reading panel, used in chat, the file sidebar, and the paper library. */
export function WorkspacePaperPreview({ projectId, path, page, quote, region, onDraft, inLibrary, onOpenLibrary, initialReadPage, onViewedPage, onVisiblePage, onBookmarked }: {
  projectId: string; path: string; page: number; quote?: string; region?: string;
  onDraft?: (prompt: string) => boolean;
  inLibrary?: boolean;
  onOpenLibrary?: (id: string, anchor: PaperEvidence) => void;
  initialReadPage?: number;
  onViewedPage?: (page: number, total: number) => void;
  onVisiblePage?: (page?: number) => void;
  onBookmarked?: (entry: PaperLibraryEntry) => void;
}) {
  const { t, i18n } = useTranslation();
  const targetLanguage = /^zh[-_](TW|HK|Hant)(?:[-_]|$)/i.test(i18n?.resolvedLanguage ?? i18n?.language ?? '') ? 'zh-TW' : 'zh-CN';
  const view = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLSpanElement>(null);
  // A note replaces the active anchor while the opening citation remains available in the toolbar.
  const [anchor, setAnchor] = useState<PaperEvidence>({ page, quote, region });
  // Requested page drives the server's single-page render.
  const [requestedPage, setRequestedPage] = useState(initialReadPage ?? page);
  // Keep document metadata available while moving between pages.
  const [preview, setPreview] = useState<{ key: string; data: Preview }>();
  // Errors and retries stay inside the page canvas.
  const [failed, setFailed] = useState<'previewError' | 'previewMissing' | 'previewForbidden'
    | 'previewSignIn' | 'previewUnexpected' | 'previewBusy' | null>(null);
  // Zoom is relative to the width that fits this viewport.
  const [zoom, setZoom] = useState(1);
  // Retry or refresh the current page without losing the reading position or zoom.
  const [attempt, setAttempt] = useState(0);
  // Hide the side panel or mobile sheet without discarding its notes and translation.
  const [panelOpen, setPanelOpen] = useState(Boolean(quote || region || (inLibrary && !onBookmarked)));
  // Returning to an anchor reveals its passage regardless of the prior tab.
  const [panelTab, setPanelTab] = useState<'citation' | 'notes'>('citation');
  // Bookmark state belongs to one PDF edition and survives a page change.
  const [bookmark, setBookmark] = useState<{ id: string; state: 'saved' | 'saving' | 'error' }>();

  const currentAnchor = requestedPage === anchor.page;
  const citationArea = currentAnchor ? parseRegion(anchor.region) : [];
  const citationRegion = citationArea.length ? anchor.region : undefined;
  const anchorQuote = currentAnchor ? anchor.quote : undefined;
  const refreshPage = () => {
    setFailed(null);
    setPreview(undefined);
    setAttempt((value) => value + 1);
  };
  const renderKey = JSON.stringify([requestedPage, anchorQuote, citationRegion]);
  const data = preview?.key === renderKey ? preview.data : undefined;
  const total = preview?.data.total;
  useEffect(() => {
    onVisiblePage?.(failed ? undefined : data?.page);
  }, [data?.page, failed, onVisiblePage]);
  const fingerprints = preview?.data.fingerprints;
  const edition = fingerprints?.[0] ? JSON.stringify(fingerprints) : undefined;
  const libraryId = edition ? `workspace:${projectId}:${edition}` : undefined;
  const isSaved = bookmark?.id === libraryId && bookmark?.state === 'saved';
  const isSaving = bookmark?.id === libraryId && bookmark?.state === 'saving';

  useEffect(() => {
    const cancellation = new AbortController();
    void api.readWorkspacePdfPage(projectId, path, requestedPage, { quote: anchorQuote, rect: citationRegion }, { signal: cancellation.signal })
      .then((response) => {
        if (!response.ok) {
          if (!cancellation.signal.aborted) {
            const reason = response.status === 404 ? 'previewMissing'
              : response.status === 403 ? 'previewForbidden'
              : response.status === 401 ? 'previewSignIn'
              : response.status === 503 ? 'previewBusy' : 'previewError';
            setFailed(reason);
          }
          return;
        }
        if (response.headers?.get('content-type')?.includes('text/html')) {
          if (!cancellation.signal.aborted) setFailed('previewUnexpected');
          return;
        }
        return response.json() as Promise<Preview>;
      }).then((result) => {
        if (cancellation.signal.aborted || !result) return;
        if (!result.image || !Array.isArray(result.areas) || !Array.isArray(result.comments)) {
          throw new Error('Invalid PDF preview response');
        }
        setPreview({ key: renderKey, data: result });
        onViewedPage?.(result.page, result.total);
      }).catch(() => { if (!cancellation.signal.aborted) setFailed('previewError'); });
    return () => cancellation.abort();
  }, [projectId, path, renderKey, requestedPage, anchorQuote, citationRegion, onViewedPage, attempt]);

  useEffect(() => {
    if (!libraryId || inLibrary) return;
    let active = true;
    void accessLibrary<PaperLibraryEntry | undefined>('readonly', (store) => store.get(libraryId)).then((entry) => {
      if (active && entry) setBookmark({ id: libraryId, state: 'saved' });
    }).catch(() => {});
    return () => { active = false; };
  }, [libraryId, inLibrary]);

  const areas = data && currentAnchor && data.page === anchor.page
    ? (data.areas.length > 0 ? data.areas : citationArea) : [];
  const excerpt = data?.excerpt || undefined;
  const evidence = data ? { page: data.page, quote: excerpt, region: boundAreas(areas) } : undefined;
  const hasCitation = Boolean(quote || region);
  const isOriginal = requestedPage === page && anchor.page === page && anchor.quote === quote && anchor.region === region;
  const resetScroll = () => view.current?.scrollTo?.({ top: 0, left: 0 });
  const revealAnchor = () => target.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
  const navigate = (next: number) => {
    if (next === requestedPage) return;
    setFailed(null);
    setRequestedPage(next);
    resetScroll();
  };
  const jump = (next: PaperEvidence) => {
    setPanelOpen(true);
    setPanelTab('citation');
    if (next.page === requestedPage && next.page === anchor.page && next.quote === anchor.quote && next.region === anchor.region) {
      if (areas.length > 0) revealAnchor();
      else resetScroll();
      return;
    }
    setFailed(null);
    setAnchor(next);
    setRequestedPage(next.page);
    resetScroll();
  };
  const saveToLibrary = () => {
    if (!libraryId || !data || isSaving) return;
    const current = { page: data.page, quote: anchorQuote ?? excerpt, region: citationRegion ?? boundAreas(areas) };
    if (isSaved) {
      onOpenLibrary?.(libraryId, current);
      return;
    }
    const entry: PaperLibraryEntry = {
      id: libraryId, title: (path.split('/').pop() ?? path).replace(/\.pdf$/i, ''), read: false,
      workspace: { projectId, path, anchor: current },
    };
    setBookmark({ id: libraryId, state: 'saving' });
    // A second tab bookmarking the same edition must preserve the existing entry and read state.
    void accessLibrary('readwrite', (store) => store.add(entry))
      .then(() => {
        setBookmark({ id: libraryId, state: 'saved' });
        onBookmarked?.(entry);
      })
      .catch((error) => setBookmark({ id: libraryId, state: error?.name === 'ConstraintError' ? 'saved' : 'error' }));
  };

  return <div className="workspace-pdf flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex shrink-0 items-center justify-between gap-1 overflow-x-auto border-b border-border bg-background px-2 py-1 md:px-3">
      <div className="flex shrink-0 items-center gap-0.5">
        <WorkspaceFileRefreshButton onRefresh={refreshPage} disabled={!data && !failed} />
        <button type="button" className={CONTROL} disabled={!data || data.page <= 1}
          aria-label={t('papers.previousPage')} title={t('papers.previousPage')} onClick={() => data && navigate(data.page - 1)}><ChevronLeft className="size-4" /></button>
        <form className="flex items-center gap-1 text-xs tabular-nums text-muted-foreground" onSubmit={(event) => {
          event.preventDefault();
          const input = event.currentTarget.elements.namedItem('page') as HTMLInputElement;
          const value = Number(input.value);
          if (!total || !input.value.trim() || !Number.isInteger(value)) return;
          const destination = Math.max(1, Math.min(total, value));
          input.value = String(destination);
          navigate(destination);
        }}>
          <input key={data?.page ?? requestedPage} name="page" type="text" inputMode="numeric" enterKeyHint="go" pattern="[0-9]*" maxLength={9}
            defaultValue={data?.page ?? requestedPage} disabled={!total} aria-label={t('papers.goToPage')}
            className="h-8 w-10 rounded-md border border-border bg-muted/30 text-center text-base text-foreground md:text-sm" />
          <span aria-hidden="true">/ {total ?? '–'}</span>
          {data && <span aria-live="polite" className="sr-only">{data.page} / {data.total}</span>}
        </form>
        <button type="button" className={CONTROL} disabled={!data || !total || data.page >= total}
          aria-label={t('papers.nextPage')} title={t('papers.nextPage')} onClick={() => data && navigate(data.page + 1)}><ChevronRight className="size-4" /></button>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <button type="button" className={CONTROL} disabled={!data || zoom <= 1} aria-label={t('papers.zoomOut')}
          title={t('papers.zoomOut')} onClick={() => setZoom((value) => Math.max(1, value - 0.25))}><Minus className="size-4" /></button>
        <button type="button" className={CONTROL + ' hidden tabular-nums sm:inline-flex'} aria-label={t('papers.fitWidth')}
          title={t('papers.fitWidth')} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button type="button" className={CONTROL} disabled={!data || zoom >= 2.5} aria-label={t('papers.zoomIn')}
          title={t('papers.zoomIn')} onClick={() => setZoom((value) => Math.min(2.5, value + 0.25))}><Plus className="size-4" /></button>
        {hasCitation && <button type="button" className={CONTROL} aria-label={t('papers.returnToCitation')}
          title={t('papers.returnToCitation')} onClick={() => jump({ page, quote, region })}>
          <Crosshair className="size-4" /><span className="hidden text-xs xl:inline">{t('papers.returnToCitation')}</span>
        </button>}
        {inLibrary && onBookmarked && <span className="grid size-8 shrink-0 place-items-center text-violet-700 dark:text-violet-300"
          role="status" title={t('shelf.saved')}><BookmarkCheck className="size-4" /><span className="sr-only">{t('shelf.saved')}</span></span>}
        {!inLibrary && libraryId && <button type="button" className={CONTROL} title={t(isSaved ? 'papers.openInLibrary' : 'papers.addToLibrary')}
          aria-label={t(isSaved ? onOpenLibrary ? 'papers.openInLibrary' : 'papers.savedToLibrary' : 'papers.addToLibrary')}
          disabled={!data || isSaving || (isSaved && !onOpenLibrary)} onClick={saveToLibrary}>
          {isSaved ? <BookmarkCheck className="size-4 text-teal-700 dark:text-teal-300" /> : <Bookmark className="size-4" />}
          <span className="hidden text-xs xl:inline">{t(isSaved ? onOpenLibrary ? 'papers.openInLibrary' : 'papers.savedToLibrary' : 'papers.addToLibrary')}</span>
        </button>}
        <button type="button" aria-expanded={panelOpen} aria-label={t('papers.readingPanel')} title={t('papers.readingPanel')}
          className={CONTROL + ' aria-expanded:bg-teal-50 aria-expanded:text-teal-800 dark:aria-expanded:bg-teal-950 dark:aria-expanded:text-teal-300'}
          onClick={() => setPanelOpen((open) => !open)}><PanelRight className="size-4" /><span className="hidden text-xs sm:inline">{t('papers.readingPanel')}</span></button>
      </div>
    </div>
    {bookmark?.id === libraryId && bookmark?.state === 'error' && <p role="alert" className="border-b border-border px-3 py-1 text-sm text-destructive">{t('papers.storageError')}</p>}
    <div className="workspace-pdf-content relative flex min-h-0 flex-1 flex-col">
      <div ref={view} className="workspace-pdf-canvas min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain bg-zinc-100 px-2 py-3 dark:bg-zinc-950 md:p-5">
        {failed ? <div role="alert" className="mx-auto max-w-sm space-y-3 rounded-xl border border-border bg-background p-5 text-sm">
          <p>{t(`papers.${failed}`)}</p>
          <div className="flex flex-wrap items-center gap-2">
            <button className={CONTROL + ' border border-border'} type="button" onClick={refreshPage}>
              {t('papers.reflowRetry')}
            </button>
            <WorkspaceFileDownloadButton projectId={projectId} filePath={path} />
          </div>
        </div> : !data ? <p role="status" className="flex items-center justify-center gap-2 p-5 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden />{t('papers.loadingPdf')}
        </p> : <>
          {isOriginal && hasCitation && areas.length === 0 && (
            <p role="status" className="mx-auto mb-2 max-w-[760px] text-xs text-muted-foreground">{t('papers.anchorNotFound')}</p>
          )}
            <div className="workspace-pdf-sheet relative mx-auto bg-white shadow-[0_2px_12px_#0002] ring-1 ring-black/5"
              style={{ '--pdf-zoom': zoom } as CSSProperties}>
              <img className="block h-auto w-full" width={data.width} height={data.height}
                alt={t('papers.notePage', { page: data.page })} src={`data:image/png;base64,${data.image}`}
                onLoad={revealAnchor} onError={() => setFailed('previewError')} />
              {areas.map(([left, top, width, height], index) => <span key={index} ref={index === 0 ? target : undefined}
                className="pointer-events-none absolute rounded-[2px] border border-amber-600/80 bg-amber-300/35"
                style={{ left: `${left * 100}%`, top: `${top * 100}%`, width: `${width * 100}%`, height: `${height * 100}%` }} />)}
            </div>
        </>}
      </div>
      <aside hidden={!panelOpen} aria-label={t('papers.readingPanel')}
        className="workspace-pdf-sidebar h-[40dvh] min-h-0 shrink-0 border-t border-border">
        <WorkspaceCitationPanel edition={edition} source={{ projectId, path }} evidence={evidence} excerpt={excerpt}
          comments={data?.comments ?? []} page={data?.page ?? requestedPage} target={targetLanguage}
          tab={panelTab} setTab={setPanelTab} onNavigate={jump} onDraft={onDraft} />
      </aside>
    </div>
  </div>;
}
