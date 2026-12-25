import { useEffect, useState } from 'react';
import { BookOpen, CloudUpload, ExternalLink, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ApiRequestError, api, readApiJson } from '@/shared/api';
import type { PaperEvidenceNote, PaperEvidenceSource } from '@/shared/types';

type Status = { connected: boolean; name?: string };
type Summary = { title: string; url: string; tagsAdded: number; highlights: number; childNotes: number; conflicts: number; failed: number };
const INPUT = 'w-full rounded-md border border-border bg-background px-2.5 py-2 text-base md:text-sm';
const BUTTON = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md bg-teal-700 px-3 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50';
const ERROR_CODES = new Set(['ZOTERO_RECONNECT', 'ZOTERO_PERMISSION', 'ZOTERO_ITEM_MISSING', 'ZOTERO_AMBIGUOUS', 'ZOTERO_CONFLICT', 'ZOTERO_BUSY', 'ZOTERO_BAD_INPUT', 'ZOTERO_BAD_KEY']);

function errorCode(error: unknown): string {
  return error instanceof ApiRequestError && error.code && ERROR_CODES.has(error.code) ? error.code : 'ZOTERO_WRITE_FAILED';
}

function ZoteroCloudControls({ paper, notes, workspace }: {
  paper?: { reference?: string };
  notes: PaperEvidenceNote[];
  workspace?: PaperEvidenceSource & { edition: string };
}) {
  const { t } = useTranslation();
  // Account metadata contains no key and is fetched when opening the controls.
  const [status, setStatus] = useState<Status>();
  // Keep account changes and sync requests mutually exclusive.
  const [busy, setBusy] = useState(false);
  // Only explicitly selected records are copied to Zotero.
  const [selected, setSelected] = useState<string[]>([]);
  // Retain the sync outcome and allow opening the corresponding cloud item.
  const [summary, setSummary] = useState<Summary>();
  // Errors use translated status codes without displaying any upstream payload.
  const [error, setError] = useState<string>();
  const context = notes.filter((note) => selected.includes(note.id));

  useEffect(() => {
    const controller = new AbortController();
    void api.zoteroCloudStatus({ signal: controller.signal })
      .then(readApiJson<{ data: Status }>)
      .then(({ data }) => { if (!controller.signal.aborted) setStatus(data); })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          const code = errorCode(cause);
          setError(code);
          if (code === 'ZOTERO_RECONNECT') setStatus({ connected: false });
        }
      });
    return () => controller.abort();
  }, []);

  const run = async <T,>(response: () => Promise<Response>, onSuccess: (data: T) => void) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setSummary(undefined);
    try {
      const { data } = await readApiJson<{ data: T }>(await response());
      onSuccess(data);
    } catch (cause) { setError(errorCode(cause)); }
    finally { setBusy(false); }
  };

  return <div className="space-y-3 pt-3 text-sm">
    {!status && !error && <p role="status" className="text-muted-foreground">{t('papers.zoteroChecking')}</p>}
    {status?.connected === false && <form className="space-y-2" onSubmit={(event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const key = String(new FormData(form).get('apiKey') ?? '').trim();
      if (!key) return;
      form.reset();
      void run<Status>(() => api.connectZoteroCloud(key), setStatus);
    }}>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('papers.zoteroKeyHelp')}</p>
      <a className="inline-flex items-center gap-1 text-teal-700 underline dark:text-teal-300"
        href="https://www.zotero.org/settings/keys/new" target="_blank" rel="noopener noreferrer">
        {t('papers.zoteroCreateKey')}<ExternalLink className="size-3" aria-hidden />
      </a>
      <input name="apiKey" type="password" autoComplete="off" spellCheck={false} required minLength={16} maxLength={128}
        aria-label={t('papers.zoteroKey')} placeholder={t('papers.zoteroKey')} className={INPUT} />
      <button type="submit" disabled={busy} className={BUTTON}>{t('papers.zoteroConnect')}</button>
    </form>}
    {status?.connected && <>
      <div className="flex items-center justify-between gap-2">
        <p className="min-w-0 truncate text-xs text-muted-foreground">{t('papers.zoteroConnected', { name: status.name || 'Zotero' })}</p>
        <button type="button" className="shrink-0 text-xs underline" disabled={busy}
          onClick={() => void run<Status>(api.disconnectZoteroCloud, setStatus)}>{t('papers.zoteroDisconnect')}</button>
      </div>
      {paper && <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const reference = String(form.get('reference') ?? '').trim();
        const tags = String(form.get('tags') ?? '').split(/[,，\n]+/).map((tag) => tag.trim()).filter(Boolean);
        void run<Summary>(() => api.syncZoteroPaper({ reference, tags, workspace,
          notes: context.map(({ id, page, category, quote, comment, region }) => ({ id, page, category, quote, comment, region })),
        }), setSummary);
      }}>
        <label className="block space-y-1">
          <span className="text-xs font-medium">{t('papers.zoteroTarget')}</span>
          <input name="reference" required maxLength={512} defaultValue={paper.reference ?? ''} className={INPUT}
            placeholder={t('papers.zoteroTarget')} autoCapitalize="none" />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium">{t('papers.zoteroTags')}</span>
          <input name="tags" maxLength={2500} className={INPUT} placeholder={t('papers.zoteroTagHint')} />
        </label>
        {notes.length > 0 && <fieldset className="space-y-1">
          <legend className="text-xs font-medium">{t('papers.zoteroSelectNotes')}</legend>
          <ul className="max-h-40 space-y-1 overflow-auto rounded-md border border-border p-1.5">
            {notes.map((note) => <li key={note.id}>
              <label className="flex items-start gap-2 rounded p-1 hover:bg-muted">
                <input type="checkbox" className="mt-1" checked={selected.includes(note.id)} disabled={busy}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((ids) => checked ? [...ids, note.id] : ids.filter((id) => id !== note.id));
                  }} />
                <span className="min-w-0 break-words text-xs">
                  {t('papers.notePage', { page: note.page })} · {note.comment}
                </span>
              </label>
            </li>)}
          </ul>
        </fieldset>}
        <button type="submit" disabled={busy} className={BUTTON}>
          {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <CloudUpload className="size-4" aria-hidden />}
          {t('papers.zoteroSync')}
        </button>
      </form>}
    </>}
    {summary && <div className="space-y-1 rounded-md border border-border bg-muted/40 p-2.5" role="status">
      <a href={summary.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium underline">
        {summary.title || t('papers.zoteroOpen')}<ExternalLink className="size-3" aria-hidden />
      </a>
      <p>{t('papers.zoteroOutcome', summary)}</p>
      {Boolean(summary.conflicts || summary.failed) && <p className="text-destructive">{t('papers.zoteroPartial', summary)}</p>}
    </div>}
    {error && <p role="alert" className="text-xs text-destructive">{t(`papers.${error}`)}</p>}
  </div>;
}

/** Adds the Zotero cloud connection and selective publishing to the paper library and readers. */
export function ZoteroCloudPanel({ paper, notes = [], workspace }: {
  paper?: { reference?: string };
  notes?: PaperEvidenceNote[];
  workspace?: PaperEvidenceSource & { edition: string };
}) {
  const { t } = useTranslation();
  // Defer the request until the user opens the panel, then preserve their work when collapsed.
  const [visited, setVisited] = useState(false);
  return <details className="rounded-lg border border-border bg-background p-2.5" onToggle={(event) => {
    if (event.currentTarget.open) setVisited(true);
  }}>
    <summary className="cursor-pointer text-sm font-medium">
      <BookOpen className="mr-1.5 inline size-4 align-text-bottom" aria-hidden />{t(paper ? 'papers.zoteroPanel' : 'papers.zoteroConnection')}
    </summary>
    {visited && <ZoteroCloudControls paper={paper} notes={notes} workspace={workspace} />}
  </details>;
}
