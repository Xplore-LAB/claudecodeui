import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deliverPaperExport, evidenceHref } from '@/modules/paper-library/utils/evidenceExport';
import { withEditions, withNotes } from '@/modules/paper-library/evidenceStore';
import { ZoteroCloudPanel } from '@/modules/paper-library/ZoteroCloudPanel';
import type { PaperEvidence, PaperEvidenceNote, PaperEvidenceSource } from '@/shared/types';
import { createUuid } from '@/shared/utils';

const CATEGORIES: PaperEvidenceNote['category'][] = ['question', 'method', 'result', 'limitation', 'idea'];

/** Used by PaperReader to save and review notes for the current edition. */
export function PaperNotes({ edition, title, draft, onCancel, onNavigate, onAsk, source, reference, onExportPdf, exportProjectId }: {
  edition: string;
  title: string;
  draft?: PaperEvidence;
  onCancel: () => void;
  onNavigate: (evidence: PaperEvidence) => void;
  source?: PaperEvidenceSource;
  reference?: string;
  exportProjectId?: string;
  onExportPdf: (notes: PaperEvidenceNote[]) => Promise<void>;
  onAsk?: (note: PaperEvidenceNote, question: string) => boolean;
}) {
  const { t } = useTranslation();
  // Keep the durable records indexed to the current edition.
  const [notes, setNotes] = useState<PaperEvidenceNote[]>([]);
  // The filter is applied to source quotes and interpretations without modifying either.
  const [query, setQuery] = useState('');
  // Capture storage errors and guard against repeated saves.
  const [saveState, setSaveState] = useState<'ready' | 'saving' | 'error'>('ready');

  // A DOI or bibliography entry groups versions without changing where their notes point.
  const [citation, setCitation] = useState(reference ?? '');
  // The note being edited keeps its existing evidence location.
  const [editingId, setEditingId] = useState<string>();
  // Wait for a deliberate confirmation before removing a stored note.
  const [deleteId, setDeleteId] = useState<string>();
  // Export only the entries explicitly selected from this edition.
  const [selected, setSelected] = useState<string[]>([]);
  // File export runs independently of annotation edits.
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    let active = true;
    void withEditions<{ reference: string } | undefined>('readonly', (store) => store.get(edition)).then((entry) => {
      if (active && entry) setCitation(entry.reference);
    }).catch(() => { if (active) setSaveState('error'); });
    return () => { active = false; };
  }, [edition]);

  useEffect(() => {
    let active = true;
    void withNotes<PaperEvidenceNote[]>('readonly', (store) => store.index('edition').getAll(edition)).then((result) => {
      if (active) setNotes(result.sort((a, b) => b.savedAt - a.savedAt));
    }).catch(() => { if (active) setSaveState('error'); });
    return () => { active = false; };
  }, [edition]);

  // Keep a failed handoff visible while preserving the question for retry.
  const [askError, setAskError] = useState<string>();

  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (draft && disclosure.current) disclosure.current.open = true;
  }, [draft]);

  const exportNotes = notes.filter((note) => selected.includes(note.id));

  function exportMarkdown() {
    const lines = [`# ${title}`, citation, `PDF: ${edition}`, ''];
    for (const note of exportNotes) {
      const href = evidenceHref(note);
      const label = t('papers.notePage', { page: note.page });
      lines.push(`## ${t(`papers.note_${note.category}`)}`, href ? `[${label}](${href})` : label,
        t(note.review === 'pending' ? 'papers.agentDraft' : note.review === 'verified' ? 'papers.agentVerified' : 'papers.humanNote'));
      if (note.quote) lines.push(...note.quote.split('\n').map((line) => '> ' + line));
      if (note.region) lines.push(`Region: ${note.region}`);
      lines.push('', note.comment, '');
    }
    void deliverPaperExport(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }), 'paper-notes.md', exportProjectId)
      .catch(() => setSaveState('error'));
  }

  const filter = query.trim().toLocaleLowerCase();
  return (
    <details ref={disclosure} className="shrink-0 rounded border border-border bg-background px-3 py-1">
      <summary className="cursor-pointer text-sm font-medium">{t('papers.evidenceNotes', { count: notes.length })}</summary>
      <div className="max-h-60 space-y-2 overflow-auto py-2 text-sm">
        {draft && (
          <form key={JSON.stringify(draft)} className="space-y-2" onSubmit={(event) => {
            event.preventDefault();
            if (saveState === 'saving') return;
            const fields = new FormData(event.currentTarget);
            const comment = String(fields.get('comment') ?? '').trim();
            if (!comment) return;
            const category = fields.get('category') as PaperEvidenceNote['category'];
            const note: PaperEvidenceNote = { ...draft, id: createUuid(), title, edition,
              category, comment, source, savedAt: Date.now() };
            setSaveState('saving');
            void withNotes('readwrite', (store) => store.add(note)).then(() => {
              setNotes((current) => [note, ...current]);
              setSaveState('ready');
              onCancel();
            }).catch(() => setSaveState('error'));
          }}>
            <p className="line-clamp-3 whitespace-pre-wrap text-muted-foreground">{draft.quote || t('papers.regionEvidence')}</p>
            <label className="flex items-center gap-2">{t('papers.noteCategory')}
              <select name="category" className="rounded border border-border bg-background p-1" defaultValue="method">
                {CATEGORIES.map((category) => <option key={category} value={category}>{t(`papers.note_${category}`)}</option>)}
              </select>
            </label>
            <textarea name="comment" aria-label={t('papers.noteComment')} placeholder={t('papers.noteComment')}
              className="w-full rounded border border-border bg-background p-2" required maxLength={4000} />
            <div className="flex gap-2">
              <button type="submit" className="rounded bg-primary px-2 py-1 text-primary-foreground" disabled={saveState === 'saving'}>{t('papers.noteSave')}</button>
              <button type="button" className="rounded border border-border px-2 py-1" disabled={saveState === 'saving'} onClick={onCancel}>{t('buttons.cancel')}</button>
            </div>
          </form>
        )}
        <details className="rounded border border-border p-2">
          <summary className="cursor-pointer">{t('papers.linkEdition')}</summary>
          <form key={citation} className="mt-1 flex gap-2" onSubmit={(event) => {
            event.preventDefault();
            const reference = String(new FormData(event.currentTarget).get('reference') ?? '').trim();
            void withEditions('readwrite', (store) => store.put({ edition, reference })).then(() => {
              setCitation(reference);
              setSaveState('ready');
            }).catch(() => setSaveState('error'));
          }}>
            <input name="reference" aria-label={t('papers.reference')} placeholder={t('papers.reference')}
              maxLength={600} defaultValue={citation} className="min-w-0 flex-1 rounded border border-border bg-background p-1" />
            <button type="submit" className="rounded border border-border px-2 py-1">{t('papers.saveReference')}</button>
          </form>
        </details>
        <ZoteroCloudPanel key={citation} paper={{ reference: citation }} notes={notes}
          workspace={source ? { ...source, edition } : undefined} />
        {exportNotes.length > 0 && <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded border border-border px-2 py-1" onClick={exportMarkdown}>{t('papers.exportNotes')}</button>
          <button type="button" className="rounded border border-border px-2 py-1"
            disabled={exporting || exportNotes.some((note) => !note.region)}
            onClick={() => {
              setExporting(true);
              void onExportPdf(exportNotes).catch(() => setSaveState('error')).finally(() => setExporting(false));
            }}>{t(exporting ? 'papers.exportingPdf' : 'papers.exportPdf')}</button>
        </div>}
        {saveState === 'error' && <p role="alert">{t('papers.storageError')}</p>}
        {notes.length > 0 && (
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            className="w-full rounded border border-border bg-background p-1" aria-label={t('papers.noteSearch')} placeholder={t('papers.noteSearch')} />
        )}
        {notes.filter((note) => (note.comment + '\n' + (note.quote ?? '')).toLocaleLowerCase().includes(filter)).map((note) => (
          <article key={note.id} className="space-y-1 border-t border-border pt-2">
            <button type="button" className="underline" onClick={() => onNavigate(note)}>
              {t('papers.notePage', { page: note.page })} · {t(`papers.note_${note.category}`)}
            </button>
            {note.quote && <blockquote className="whitespace-pre-wrap border-l-2 pl-2 text-muted-foreground">{note.quote}</blockquote>}
            {editingId === note.id ? <form className="space-y-1" onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const comment = String(fields.get('comment') ?? '').trim();
              const category = fields.get('category') as PaperEvidenceNote['category'];
              if (!comment) return;
              const revised: PaperEvidenceNote = { ...note, comment, category, review: note.review ? 'pending' : undefined };
              void withNotes('readwrite', (store) => store.put(revised)).then(() => {
                setNotes((entries) => entries.map((entry) => entry.id === note.id ? revised : entry));
                setEditingId(undefined);
              }).catch(() => setSaveState('error'));
            }}>
              <select name="category" aria-label={t('papers.noteCategory')} defaultValue={note.category}
                className="rounded border border-border bg-background p-1">
                {CATEGORIES.map((category) => <option key={category} value={category}>{t(`papers.note_${category}`)}</option>)}
              </select>
              <textarea name="comment" aria-label={t('papers.noteComment')} defaultValue={note.comment} required maxLength={4000}
                className="w-full rounded border border-border bg-background p-2" />
              <button type="submit" className="mr-2 underline">{t('papers.noteSave')}</button>
              <button type="button" className="underline" onClick={() => setEditingId(undefined)}>{t('buttons.cancel')}</button>
            </form> : <p className="whitespace-pre-wrap">{note.comment}</p>}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {!note.review && <span className="text-muted-foreground">{t('papers.humanNote')}</span>}
              <label className="flex items-center gap-1"><input type="checkbox" checked={selected.includes(note.id)}
                onChange={(event) => setSelected((ids) => event.target.checked ? [...ids, note.id] : ids.filter((id) => id !== note.id))} />
                {t('papers.selectForExport')}</label>
              <button type="button" className="underline" onClick={() => setEditingId(note.id)}>{t('papers.noteEdit')}</button>
              {deleteId === note.id ? <>
                <button type="button" className="text-destructive underline" onClick={() => {
                  void withNotes('readwrite', (store) => store.delete(note.id)).then(() => {
                    setNotes((entries) => entries.filter((entry) => entry.id !== note.id));
                    setSelected((ids) => ids.filter((id) => id !== note.id));
                    setDeleteId(undefined);
                  }).catch(() => setSaveState('error'));
                }}>{t('papers.noteDeleteConfirm')}</button>
                <button type="button" className="underline" onClick={() => setDeleteId(undefined)}>{t('buttons.cancel')}</button>
              </> : <button type="button" className="underline" onClick={() => setDeleteId(note.id)}>{t('papers.noteDelete')}</button>}
            </div>
            {note.review && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{t(note.review === 'pending' ? 'papers.agentDraft' : 'papers.agentVerified')}</span>
                {note.review === 'pending' && <button type="button" className="underline" onClick={() => {
                  const verified: PaperEvidenceNote = { ...note, review: 'verified' };
                  void withNotes('readwrite', (store) => store.put(verified)).then(() => {
                    setNotes((entries) => entries.map((entry) => entry.id === note.id ? verified : entry));
                  }).catch(() => setSaveState('error'));
                }}>{t('papers.agentVerify')}</button>}
              </div>
            )}
            {onAsk && (
              <details>
                <summary className="cursor-pointer text-primary">{t('papers.askAgent')}</summary>
                <form className="mt-1 flex flex-wrap gap-2" onSubmit={(event) => {
                  event.preventDefault();
                  const question = String(new FormData(event.currentTarget).get('question') ?? '').trim();
                  if (question) setAskError(onAsk(note, question) ? undefined : note.id);
                }}>
                  <input name="question" className="min-w-36 flex-1 rounded border border-border px-2 py-1"
                    aria-label={t('papers.agentQuestion')} placeholder={t('papers.agentQuestion')} required maxLength={500} />
                  <button type="submit" className="rounded border border-border px-2 py-1">{t('papers.agentToChat')}</button>
                </form>
                {askError === note.id && <p role="alert">{t('papers.agentHandoffError')}</p>}
              </details>
            )}
          </article>
        ))}
      </div>
    </details>
  );
}
