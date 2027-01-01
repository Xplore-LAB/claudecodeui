import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Download, ExternalLink, Globe, MessageSquarePlus, MoreHorizontal, Upload } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { useTranslation } from 'react-i18next';

import { PaperDiscussion } from '@/modules/paper-library/PaperDiscussion';
import { PaperShelf } from '@/modules/paper-library/PaperShelf';
import { useReadingHistory } from '@/modules/paper-library/hooks/useReadingHistory';
import { paperReference, readingKey } from '@/modules/paper-library/utils/shelf';
import '@/modules/paper-library/PaperShelf.css';
import { PaperReaderBoundary } from '@/modules/paper-library/PaperReaderBoundary';
import { WorkspacePaperPreview } from '@/modules/paper-library/WorkspacePaperPreview';
import { ZoteroCloudPanel } from '@/modules/paper-library/ZoteroCloudPanel';
import { accessLibrary } from '@/modules/paper-library/libraryStore';
import { api, readApiJson } from '@/shared/api';
import type { PaperEvidence, PaperLibraryEntry } from '@/shared/types';
import { createUuid } from '@/shared/utils';
import { WorkspaceFileDownloadButton } from '@/shared/ui/WorkspaceFileDownloadButton';

const PaperReader = lazy(() => import('@/modules/paper-library/PaperReader'));

type Reflow = NonNullable<PaperLibraryEntry['reflow']>;

function ReflowArticle({ content }: { content: Reflow }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <article className="prose mx-auto w-full max-w-[68ch] break-words px-5 py-6 text-[17px] leading-relaxed dark:prose-invert [&_.katex-display]:overflow-x-auto">
        <ReactMarkdown remarkPlugins={[remarkGfm, [remarkMath, { singleDollarTextMath: false }]]}
          rehypePlugins={[rehypeKatex]} skipHtml
          components={{
            img: ({ src, alt }) => {
              const key = typeof src === 'string' ? src.replace(/^\.\//, '') : '';
              const image = Object.prototype.hasOwnProperty.call(content.images, key) ? content.images[key] : undefined;
              return image ? <img src={image} alt={alt || ''} loading="lazy" className="mx-auto h-auto max-w-full" /> : null;
            },
            table: ({ children }) => <div className="overflow-x-auto"><table>{children}</table></div>,
          }}>
          {content.markdown}
        </ReactMarkdown>
      </article>
    </div>
  );
}

function LocalPdfLink({ file }: { file: File }) {
  const { t } = useTranslation();
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const anchor = link.current;
    if (!anchor) return;
    const url = URL.createObjectURL(file.slice(0, file.size, 'application/pdf'));
    anchor.href = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return <a ref={link} target="_blank" rel="noreferrer" className="work-control px-2 underline">{t('papers.open')}</a>;
}

function parseDoi(value: string): string | undefined {
  let doi = value.trim().replace(/^doi:\s*/i, '');
  if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(doi)) {
    try {
      doi = decodeURIComponent(new URL(doi).pathname.slice(1));
    } catch {
      return undefined;
    }
  }
  if (!/^10\.[0-9]{4,9}\/[^\s\x00-\x1f\x7f]+$/.test(doi) || doi.length > 512
    || doi.split('/').some((part) => part === '.' || part === '..')) return undefined;
  return doi;
}

function doiUrl(doi: string): string {
  return `https://doi.org/${doi.split('/').map(encodeURIComponent).join('/')}`;
}

/** Used by the project workspace to manage local PDFs and bookmarked workspace copies. */
export function PaperLibrary({ projectId, initialPaperId, initialAnchor, onBrowseFiles, target, onDraft }: {
  projectId?: string; initialPaperId?: string; initialAnchor?: PaperEvidence;
  onBrowseFiles?: () => void; target?: string; onDraft?: (text: string) => boolean;
} = {}) {
  const { t } = useTranslation();
  // The list reflects committed IndexedDB records.
  const [papers, setPapers] = useState<PaperLibraryEntry[]>([]);
  // An unsaved project preview becomes a shelf entry only after a successful bookmark.
  const [selection, setSelection] = useState<{ id: string; preview?: PaperLibraryEntry; anchor?: PaperEvidence } | undefined>(
    initialPaperId ? { id: initialPaperId, anchor: initialAnchor } : undefined);
  // Collapse the import panel after a successful import, keeping it open on errors.
  const [adding, setAdding] = useState(false);
  // Keep secondary reader actions out of the narrow title row.
  const [options, setOptions] = useState(false);
  // Snapshot the chosen sources and page while the user edits a question.
  const [discussion, setDiscussion] = useState<{ papers: PaperLibraryEntry[]; page?: number }>();
  // Tell the user why a repeated DOI opened immediately.
  const [duplicate, setDuplicate] = useState(false);
  // Disable mutations until initial loading or the current database operation completes.
  const [busy, setBusy] = useState(true);
  // Show failures without discarding the user's current library view.
  const [error, setError] = useState<'storageError' | 'invalidPdf' | 'downloadError' | 'downloadBusy' | 'downloadUnavailable'>();
  // Keep the citation available for correction and retry after a failed download.
  const [reference, setReference] = useState('');
  // Preserve PDF selection when opening the publisher pane for its DOI.
  const [publisherDoi, setPublisherDoi] = useState<string>();
  const inputDoi = parseDoi(reference);
  // Indicate the network operation while the existing busy state protects local writes.
  const [downloading, setDownloading] = useState(false);
  // Keep the original PDF accessible while a paper is converted.
  const [reflowViewId, setReflowViewId] = useState<string>();
  // Track the paper whose conversion is in progress so reads can continue.
  const [convertingId, setConvertingId] = useState<string>();
  // Failures belong to a specific paper, even when selection changes mid-request.
  const [reflowErrorId, setReflowErrorId] = useState<string>();
  const entries = useMemo(() => papers.filter(entry => !entry.workspace || entry.workspace.projectId === projectId), [papers, projectId]);
  const saved = entries.find(entry => entry.id === selection?.id);
  const paper = saved ?? selection?.preview;
  // Only the page reported by the current reader can become a discussion reference.
  const [visiblePage, setVisiblePage] = useState<number>();
  const activeKey = paper && readingKey(paper);
  const reading = useReadingHistory(activeKey);
  const progress = activeKey ? reading.history[activeKey]?.position : undefined;
  const open = (entry?: PaperLibraryEntry, exists = false) => {
    setPublisherDoi(undefined);
    setDuplicate(exists);
    setAdding(false);
    setOptions(false);
    setVisiblePage(undefined);
    setSelection(entry ? { id: entry.id, preview: entry } : undefined);
  };

  useEffect(() => {
    let active = true;
    void accessLibrary<PaperLibraryEntry[]>('readonly', (store) => store.getAll()).then(
      (entries) => { if (active) setPapers(entries); },
      () => { if (active) setError('storageError'); },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  const importPdf = async (candidate: File, doi?: string) => {
    setBusy(true);
    setError(undefined);
    try {
      if (await candidate.slice(0, 5).text() !== '%PDF-') {
        setError('invalidPdf');
        return;
      }
      const entry = { id: createUuid(), title: candidate.name.replace(/\.pdf$/i, ''), file: candidate, read: false, ...(doi ? { doi } : {}) };
      await accessLibrary('readwrite', (store) => store.add(entry));
      setPapers((previous) => [entry, ...previous]);
      open(entry);
    } catch {
      setError('storageError');
    } finally {
      setBusy(false);
    }
  };

  const fetchPaper = async () => {
    const citation = reference.trim().replace(/\s+/g, ' ');
    if (busy || !citation) return;
    const existing = inputDoi && entries.find(entry => entry.doi?.toLowerCase() === inputDoi.toLowerCase());
    if (existing) {
      setError(undefined);
      open(existing, true);
      return;
    }
    setBusy(true);
    setDownloading(true);
    setError(undefined);
    try {
      const response = await api.downloadPaper(citation);
      if (!response.ok) {
        setError(response.status === 429 ? 'downloadBusy' : response.status === 503 ? 'downloadUnavailable' : 'downloadError');
        return;
      }
      const filename = decodeURIComponent(response.headers.get('X-Paper-Filename') || 'Paper.pdf');
      await importPdf(new File([await response.blob()], filename, { type: 'application/pdf' }), inputDoi);
    } catch {
      setError('downloadError');
    } finally {
      setBusy(false);
      setDownloading(false);
    }
  };

  const showReflow = async (entry: PaperLibraryEntry) => {
    if (!entry.file) return;
    setReflowViewId(entry.id);
    if (entry.reflow || convertingId) return;
    setReflowErrorId(undefined);
    setConvertingId(entry.id);
    try {
      const { data } = await readApiJson<{ data: Reflow }>(await api.reflowPaper(entry.file));
      // Merge into the latest record so read status stays correct during parsing.
      const request = await accessLibrary<PaperLibraryEntry | undefined>('readonly', (store) => store.get(entry.id));
      if (!request?.file) throw new Error('Paper is missing');
      const updated = { ...request, reflow: data };
      await accessLibrary('readwrite', (store) => store.put(updated));
      setPapers((previous) => previous.map((item) => item.id === entry.id ? updated : item));
    } catch {
      setReflowErrorId(entry.id);
    } finally {
      setConvertingId(undefined);
    }
  };

  const toggleRead = async (entry: PaperLibraryEntry) => {
    setBusy(true);
    setError(undefined);
    try {
      const updated = { ...entry, read: !entry.read };
      await accessLibrary('readwrite', (store) => store.put(updated));
      setPapers((previous) => previous.map((item) => item.id === updated.id ? updated : item));
    } catch {
      setError('storageError');
    } finally {
      setBusy(false);
    }
  };

  const workspaceAnchor = selection?.anchor ?? paper?.workspace?.anchor;
  const notice = error ? t('papers.' + error) : reading.failed ? t('shelf.notSaved') : undefined;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
      {notice && <p role="alert" className="px-3 py-2 text-sm text-destructive">{notice}</p>}
      <div className="paper-library flex min-h-0 flex-1" data-reading={paper || publisherDoi ? true : undefined}>
        <PaperShelf adding={adding} setAdding={setAdding} projectId={projectId} entries={entries} current={activeKey} busy={busy} open={open}
          onBrowseFiles={onBrowseFiles} reading={reading} compare={onDraft && (pair => setDiscussion({ papers: pair }))}>
          <label className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ring ${busy ? 'opacity-50' : 'cursor-pointer hover:bg-muted'}`}>
            <Upload className="h-4 w-4" aria-hidden />
            {t('papers.import')}
            <input type="file" className="sr-only" accept=".pdf,application/pdf" disabled={busy} onChange={(event) => {
              const candidate = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (candidate) void importPdf(candidate);
            }} />
          </label>
          <form className="flex flex-col gap-2" onSubmit={(event) => {
            event.preventDefault();
            void fetchPaper();
          }}>
            <textarea aria-label={t('papers.reference')} placeholder={t('papers.reference')} value={reference}
              rows={2} maxLength={2000} onChange={(event) => setReference(event.target.value)}
              className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-base md:text-sm" />
            <button type="submit" disabled={busy || !reference.trim()}
              className="shelf-primary">
              <Download className="h-4 w-4" aria-hidden />{t(downloading ? 'papers.downloading' : 'papers.download')}
            </button>
            {inputDoi && (
              <button type="button" onClick={() => setPublisherDoi(inputDoi)}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted">
                <Globe className="h-4 w-4" aria-hidden />{t('papers.browseDoi')}
              </button>
            )}
          </form>
          <p className="text-xs text-muted-foreground">{t('papers.local')}</p>
          <ZoteroCloudPanel />
        </PaperShelf>
        {publisherDoi ? (
          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center gap-3 border-b border-border p-3 text-sm">
              <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted" onClick={() => { setVisiblePage(undefined); setPublisherDoi(undefined); }}>
                {t(paper ? 'papers.backToPdf' : 'papers.back')}
              </button>
              <span className="min-w-0 flex-1 truncate font-medium" title={publisherDoi}>{publisherDoi}</span>
              <a href={doiUrl(publisherDoi)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                <ExternalLink className="h-4 w-4" aria-hidden />{t('papers.openPublisherTab')}
              </a>
            </div>
            <p className="border-b border-border px-3 py-2 text-xs text-muted-foreground">{t('papers.publisherHint')}</p>
            <iframe title={t('papers.browseDoi')} key={publisherDoi} src={doiUrl(publisherDoi)}
              sandbox="allow-scripts" referrerPolicy="no-referrer" className="min-h-0 w-full flex-1 border-0 bg-white" />
          </section>
        ) : paper ? (
          <section className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-1 border-b border-border px-2 py-1 text-sm">
              <button className="work-control w-11 shrink-0" aria-label={t('papers.back')} onClick={() => open()}><ArrowLeft size={18} /></button>
              <h2 className="min-w-0 flex-1 truncate font-medium" title={paper.title}>{paper.title}</h2>
              {onDraft && <button className="work-control shrink-0 gap-1.5 px-2 font-medium text-violet-700 dark:text-violet-300"
                onClick={() => setDiscussion({ papers: [paper], page: reflowViewId === paper.id ? undefined : visiblePage })}>
                <MessageSquarePlus size={17} />{t('shelf.ask')}</button>}
              <button className="work-control w-11 shrink-0" aria-label={t('shelf.showActions')} aria-expanded={options}
                onClick={() => setOptions(!options)}><MoreHorizontal size={19} /></button>
            </div>
            {duplicate && <p role="status" className="px-3 py-2 text-xs text-muted-foreground">{t('shelf.duplicates')}</p>}
            {options && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1 text-sm">
              {saved && <button type="button" disabled={busy || convertingId === paper.id} onClick={() => void toggleRead(paper)} className="work-control border px-2">
                {t(paper.read ? 'papers.markUnread' : 'papers.markRead')}
              </button>}
              {paper.doi && <button type="button" className="work-control px-2 underline" onClick={() => setPublisherDoi(paper.doi)}>
                {t('papers.browseDoi')}
              </button>}
              {paper.file && <button type="button" className="work-control border px-2"
                disabled={busy || Boolean(convertingId && convertingId !== paper.id)}
                onClick={() => { setVisiblePage(undefined); if (reflowViewId === paper.id) setReflowViewId(undefined); else void showReflow(paper); }}>
                {t(reflowViewId === paper.id ? 'papers.originalPdf' : 'papers.reflow')}
              </button>}
              {paper.file && <LocalPdfLink file={paper.file} />}
              {paper.workspace && <WorkspaceFileDownloadButton projectId={paper.workspace.projectId} filePath={paper.workspace.path} />}
            </div>}
            {paper.workspace && workspaceAnchor ? (
              <PaperReaderBoundary key={activeKey}>
                <WorkspacePaperPreview projectId={paper.workspace.projectId} path={paper.workspace.path} {...workspaceAnchor}
                  inLibrary={Boolean(saved)} initialReadPage={selection?.anchor ? undefined : progress?.page}
                  onVisiblePage={setVisiblePage} onViewedPage={reading.onViewedPage} onDraft={onDraft} onBookmarked={entry => {
                    setPapers(previous => [entry, ...previous.filter(item => item.id !== entry.id)]);
                    setSelection(previous => previous?.id === paper.id ? { id: entry.id } : previous);
                  }} />
              </PaperReaderBoundary>
            ) : paper.file && (reflowViewId === paper.id ? (
              paper.reflow ? <ReflowArticle content={paper.reflow} /> : (
                <div className="space-y-3 p-5 text-sm">
                  {reflowErrorId === paper.id ? (
                    <>
                      <p role="alert" className="text-destructive">{t('papers.reflowError')}</p>
                      <button type="button" className="underline" onClick={() => void showReflow(paper)}>{t('papers.reflowRetry')}</button>
                    </>
                  ) : <p role="status" className="text-muted-foreground">{t('papers.reflowLoading')}</p>}
                </div>
              )
            ) : <PaperReaderBoundary key={paper.id}><Suspense fallback={<p className="p-4 text-sm text-muted-foreground">{t('papers.loadingPdf')}</p>}>
              <PaperReader key={paper.id} file={paper.file} title={paper.title} reference={paper.doi} exportProjectId={projectId}
                initialPage={progress?.page} onVisiblePage={setVisiblePage} onViewedPage={reading.onViewedPage}
                onAsk={onDraft && ((note, question) => onDraft([question, t('shelf.materials'), JSON.stringify({
                  ...paperReference(paper, note.page), quote: note.quote, region: note.region, comment: note.comment,
                }), t('shelf.missing')].join('\n')))} />
            </Suspense></PaperReaderBoundary>)}
          </section>
        ) : null}
      </div>
      {discussion && onDraft && <PaperDiscussion {...discussion} target={target} onDraft={onDraft} onClose={() => setDiscussion(undefined)} />}
    </div>
  );
}
