import { Suspense, lazy, useEffect, useState } from 'react';
import { BookOpen, Download, ExternalLink, Globe, Upload } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { useTranslation } from 'react-i18next';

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
export function PaperLibrary({ projectId, initialPaperId, initialAnchor }: {
  projectId?: string; initialPaperId?: string; initialAnchor?: PaperEvidence;
} = {}) {
  const { t } = useTranslation();
  // The list reflects committed IndexedDB records.
  const [papers, setPapers] = useState<PaperLibraryEntry[]>([]);
  // These controls retain the reader's current selection and filter.
  const [selectedId, setSelectedId] = useState(initialPaperId);
  // The query narrows the visible list while retaining the selected PDF.
  const [query, setQuery] = useState('');
  // The preview URL is tied to the selected PDF and revoked when it changes.
  const [preview, setPreview] = useState<{ file: File; url: string }>();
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
  const paper = papers.find((entry) => entry.id === selectedId && (!entry.workspace || entry.workspace.projectId === projectId));
  const file = paper?.file;

  useEffect(() => {
    let active = true;
    void accessLibrary<PaperLibraryEntry[]>('readonly', (store) => store.getAll()).then(
      (entries) => { if (active) setPapers(entries); },
      () => { if (active) setError('storageError'); },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file.slice(0, file.size, 'application/pdf'));
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);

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
      setPublisherDoi(undefined);
      setSelectedId(entry.id);
    } catch {
      setError('storageError');
    } finally {
      setBusy(false);
    }
  };

  const fetchPaper = async () => {
    const citation = reference.trim().replace(/\s+/g, ' ');
    if (busy || !citation) return;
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

  const matching = papers.filter(({ title, workspace }) => (!workspace || workspace.projectId === projectId)
    && title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const previewUrl = preview && preview.file === file ? preview.url : undefined;
  const workspaceAnchor = paper?.workspace && (paper.id === initialPaperId && initialAnchor ? initialAnchor : paper.workspace.anchor);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground md:flex-row">
      <aside className={`w-full shrink-0 flex-col border-border md:flex md:w-72 md:border-r ${paper || publisherDoi ? "hidden" : "flex flex-1 md:flex-none"}`}>
        <div className="space-y-3 border-b border-border p-3">
          <label className={`inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ring ${busy ? 'opacity-50' : 'cursor-pointer hover:bg-muted'}`}>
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
              className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2 text-sm" />
            <button type="submit" disabled={busy || !reference.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">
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
          <input type="search" aria-label={t('papers.search')} placeholder={t('papers.search')} value={query} onChange={(event) => setQuery(event.target.value)}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm" />
          {error && <p role="alert" className="text-xs text-destructive">{t(`papers.${error}`)}</p>}
        </div>
        <ul className="min-h-0 overflow-y-auto p-2">
          {matching.map((entry) => (
            <li key={entry.id}>
              <button type="button" aria-pressed={entry.id === selectedId} onClick={() => { setPublisherDoi(undefined); setSelectedId(entry.id); }}
                className="block w-full rounded-lg px-3 py-2 text-left hover:bg-muted aria-pressed:bg-muted">
                <span className="block truncate text-sm font-medium" title={entry.title}>{entry.title}</span>
                <span className="text-xs text-muted-foreground">{t(entry.read ? 'papers.read' : 'papers.unread')}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {publisherDoi ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-3 text-sm">
            <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted" onClick={() => setPublisherDoi(undefined)}>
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
      ) : paper && (paper.workspace || previewUrl) ? (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-3 border-b border-border p-3 text-sm">
            <button type="button" className="shrink-0 rounded-md border border-border px-2 py-1 md:hidden" onClick={() => setSelectedId(undefined)}>{t('papers.back')}</button>
            <h2 className="min-w-0 flex-1 truncate font-semibold">{paper.title}</h2>
            <button type="button" disabled={busy || convertingId === paper.id} onClick={() => void toggleRead(paper)} className="rounded-md border border-border px-2 py-1 hover:bg-muted">
              {t(paper.read ? 'papers.markUnread' : 'papers.markRead')}
            </button>
            {paper.doi && <button type="button" className="underline" onClick={() => setPublisherDoi(paper.doi)}>
              {t('papers.browseDoi')}
            </button>}
            {paper.file && <button type="button" className="rounded-md border border-border px-2 py-1 hover:bg-muted"
              disabled={Boolean(convertingId && convertingId !== paper.id)}
              onClick={() => reflowViewId === paper.id ? setReflowViewId(undefined) : void showReflow(paper)}>
              {t(reflowViewId === paper.id ? 'papers.originalPdf' : 'papers.reflow')}
            </button>}
            {previewUrl && <a href={previewUrl} target="_blank" rel="noreferrer" className="underline">{t('papers.open')}</a>}
            {paper.workspace && <WorkspaceFileDownloadButton projectId={paper.workspace.projectId} filePath={paper.workspace.path} />}
          </div>
          {paper.workspace && workspaceAnchor ? (
            <PaperReaderBoundary key={paper.id}>
              <WorkspacePaperPreview projectId={paper.workspace.projectId} path={paper.workspace.path} {...workspaceAnchor} inLibrary />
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
            <PaperReader key={paper.id} file={paper.file} title={paper.title} reference={paper.doi} exportProjectId={projectId} />
          </Suspense></PaperReaderBoundary>)}
        </section>
      ) : (
        <div className="hidden flex-1 place-content-center md:grid justify-items-center gap-3 p-6 text-center text-sm text-muted-foreground">
          <BookOpen className="h-7 w-7" aria-hidden />
          {t(papers.length ? 'papers.select' : 'papers.empty')}
        </div>
      )}
    </div>
  );
}
