import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChangeEvent } from 'react';
import { BookOpen, Download, ExternalLink, FileText } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { api, readApiJson } from '@/shared/api';
import { Button } from '@/shared/ui';
import { useLingerRequest } from '@/modules/linger/hooks/useLingerRequest';

type LingerDocument = {
  id: string;
  title: string;
  representation_format: string;
  updated_at: string;
  current_version: { id: string } | null;
  draft_capability?: 'none' | 'read' | 'write';
  from?: { binding_kind: string }[];
};
type WikiStatus = { state: string; published_generation: number; failure_reason?: string };

function textFile(format: string, mediaType?: string) {
  return ['markdown', 'plain_text', 'text', 'md', 'txt', 'csv', 'json'].includes(format)
    || mediaType?.startsWith('text/');
}

function downloadName(disposition: string | null) {
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // A malformed encoded name can still have a plain fallback.
    }
  }
  return disposition?.match(/filename="([^"]+)"/i)?.[1] ?? disposition?.match(/filename=([^;]+)/i)?.[1]?.trim();
}

/** Used by LingerPage for the library and personal Wiki projected by the Linger account. */
export function LingerLibrary({ tenant, wiki, selectedId, select, localOrigin }: {
  tenant: string;
  wiki: boolean;
  selectedId: string | null;
  select: (id: string) => void;
  localOrigin: string | null;
}) {
  const { t } = useTranslation('common', { keyPrefix: 'linger' });
  // The selected document view uses the same scopes as Linger's library.
  const [view, setView] = useState<'owned' | 'recent' | 'shared'>('owned');
  // A failed upload can reuse its key if the user retries with the same file.
  const pending = useRef<{ file: File; key: string } | undefined>(undefined);
  const [upload, setUpload] = useState<{ busy: boolean; error?: string }>({ busy: false });
  const load = useCallback((signal: AbortSignal) => wiki
    ? api.linger.wikiDocuments(tenant, { signal })
    : api.linger.documents(view, { signal }), [tenant, view, wiki]);
  const loadWiki = useCallback((signal: AbortSignal) => api.linger.wiki(tenant, { signal }), [tenant]);
  const library = useLingerRequest<{ items: LingerDocument[] }>(load);
  const wikiStatus = useLingerRequest<WikiStatus>(loadWiki, 6000, wiki);
  const selected = library.data?.items.find(document => document.id === selectedId);
  const detailRequest = useCallback((signal: AbortSignal) => api.linger.document(selectedId ?? '', { signal }), [selectedId]);
  const detail = useLingerRequest<LingerDocument>(detailRequest, 0, Boolean(selectedId && !selected));
  const current = selected ?? (detail.data?.id === selectedId ? detail.data : undefined);

  async function uploadFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || upload.busy) return;
    if (file.size >= 49 * 1024 * 1024) {
      setUpload({ busy: false, error: t('uploadLimit') });
      return;
    }
    const previous = pending.current?.file;
    if (!previous || previous.name !== file.name || previous.size !== file.size || previous.lastModified !== file.lastModified) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      pending.current = { file, key };
    }
    setUpload({ busy: true });
    try {
      const document = await readApiJson<LingerDocument>(await api.linger.uploadDocument(tenant, wiki, file, pending.current!.key));
      pending.current = undefined;
      setView('owned');
      select(document.id);
      library.refresh();
      wikiStatus.refresh();
      setUpload({ busy: false });
    } catch (error) {
      setUpload({ busy: false, error: error instanceof Error ? error.message : t('uploadFailed') });
    }
  }

  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(220px,300px)_1fr]">
      <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {wiki ? <BookOpen className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
            {wiki ? t('wiki') : t('documents')}
          </h2>
          <Button size="sm" variant="ghost" onClick={() => { library.refresh(); wikiStatus.refresh(); }}>{t('refresh')}</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!wiki && <select aria-label={t('documentView')} value={view} onChange={event => setView(event.target.value as typeof view)}
            className="rounded-lg border border-input bg-background px-2 py-1.5 text-sm">
            <option value="owned">{t('myDocuments')}</option>
            <option value="recent">{t('recentDocuments')}</option>
            <option value="shared">{t('sharedDocuments')}</option>
          </select>}
          <label className="cursor-pointer rounded-lg border border-input px-2 py-1.5 text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-accent">
            {upload.busy ? t('uploading') : wiki ? t('importFiles') : t('uploadDocument')}
            <input type="file" aria-label={wiki ? t('importFiles') : t('uploadDocument')} className="sr-only" onChange={uploadFile} disabled={upload.busy} />
          </label>
        </div>
        {upload.error && <p role="alert" className="text-sm text-destructive">{upload.error}</p>}
        {wiki && wikiStatus.data?.state && (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            {t('publishedVersion', { version: wikiStatus.data.published_generation })}
            {wikiStatus.data.state === 'refreshing' && ` · ${t('refreshing')}`}
            {wikiStatus.data.state === 'failed' && ` · ${t('refreshFailed')}${wikiStatus.data.failure_reason ? ` (${wikiStatus.data.failure_reason})` : ''}`}
          </p>
        )}
        {(library.error || wikiStatus.error) && <p role="alert" className="text-sm text-destructive">{library.error ?? wikiStatus.error}</p>}
        {!library.data && !library.error && <p className="text-sm text-muted-foreground">{t('loading')}</p>}
        {library.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{wiki ? t('emptyWiki') : t('emptyDocuments')}</p>}
        <ul className="space-y-1">
          {library.data?.items.map(document => (
            <li key={document.id}>
              <button type="button" aria-current={current?.id === document.id ? 'true' : undefined}
                onClick={() => select(document.id)}
                className={`w-full rounded-lg px-3 py-2 text-left hover:bg-accent ${current?.id === document.id ? 'bg-accent' : ''}`}>
                <span className="block truncate text-sm font-medium">{document.title}</span>
                <span className="text-xs text-muted-foreground">
                  {document.from?.some(binding => binding.binding_kind === 'wiki_page') ? t('publishedPage') : document.representation_format}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {current ? <DocumentContent key={current.current_version?.id ?? current.id} document={current} tenant={tenant} localOrigin={localOrigin} />
        : <div className="min-h-44 rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">
          {detail.error || (selectedId ? t('openingDocument') : t('selectDocument'))}
        </div>}
    </div>
  );
}

function DocumentContent({ document, tenant, localOrigin }: { document: LingerDocument; tenant: string; localOrigin: string | null }) {
  const { t, i18n } = useTranslation('common', { keyPrefix: 'linger' });
  const version = document.current_version;
  const versionId = version?.id;
  const loadVersion = useCallback((signal: AbortSignal) => api.linger.documentVersion(versionId ?? '', { signal }), [versionId]);
  const metadata = useLingerRequest<{ filename: string; media_type: string }>(loadVersion, 0, Boolean(versionId));
  const previewable = textFile(document.representation_format, metadata.data?.media_type);
  const canDownload = Boolean(versionId || (document.draft_capability && document.draft_capability !== 'none'));
  const loadContent = useCallback((signal?: AbortSignal) => versionId
    ? api.linger.documentContent(versionId, { signal })
    : api.linger.documentLatestContent(document.id, { signal }), [versionId, document.id]);
  // The preview is tied to the selected version and downloaded only through the authenticated bridge.
  const [preview, setPreview] = useState<{ text?: string; error?: string }>({});
  // Preserve a download failure for the selected file until the user retries.
  const [downloadError, setDownloadError] = useState('');

  useEffect(() => {
    if (!canDownload || !previewable) return;
    const controller = new AbortController();
    loadContent(controller.signal)
      .then(async response => {
        if (!response.ok) await readApiJson(response);
        return response.text();
      })
      .then(text => { if (!controller.signal.aborted) setPreview({ text }); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setPreview({ error: error instanceof Error ? error.message : t('previewFailed') });
      });
    return () => controller.abort();
  }, [canDownload, loadContent, previewable, t]);

  async function download() {
    if (!canDownload) return;
    setDownloadError('');
    try {
      const response = await loadContent();
      if (!response.ok) await readApiJson(response);
      const url = URL.createObjectURL(await response.blob());
      const link = window.document.createElement('a');
      link.href = url;
      const filename = downloadName(response.headers.get('Content-Disposition'));
      const extension = filename?.match(/\.([a-z0-9]+)$/i)?.[0] ?? '';
      const nativeName = extension && !document.title.toLowerCase().endsWith(extension.toLowerCase())
        ? document.title + extension : document.title;
      link.download = versionId ? metadata.data?.filename || filename || document.title : nativeName;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : t('downloadFailed'));
    }
  }

  return (
    <article className="min-w-0 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-words text-lg font-semibold">{document.title}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{new Date(document.updated_at).toLocaleString(i18n.resolvedLanguage)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canDownload && <Button size="sm" variant="outline" onClick={() => void download()}><Download className="mr-1 h-4 w-4" />{t('download')}</Button>}
          {localOrigin && <a href={`${localOrigin}/t/${tenant}/documents/${document.id}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-teal-700 hover:underline dark:text-teal-300">
            <ExternalLink className="h-4 w-4" />{t('editInLinger')}
          </a>}
        </div>
      </div>
      {(preview.error || downloadError) && <p role="alert" className="text-sm text-destructive">{preview.error || downloadError}</p>}
      {preview.text !== undefined
        ? <div className="break-words text-sm leading-relaxed [&_a]:underline [&_pre]:overflow-x-auto">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{preview.text}</ReactMarkdown>
        </div>
        : !preview.error && <p className="text-sm text-muted-foreground">
          {!canDownload ? t('noReadableContent')
            : previewable ? t('loadingPreview') : t('downloadToView')}
        </p>}
    </article>
  );
}
