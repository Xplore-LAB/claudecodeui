import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BookOpenText, Check, ChevronLeft, ChevronRight, Link2, LoaderCircle, MessageSquare, NotebookPen, Search, Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { withNotes } from '@/modules/paper-library/evidenceStore';
import { ZoteroCloudPanel } from '@/modules/paper-library/ZoteroCloudPanel';
import { evidenceHref } from '@/modules/paper-library/utils/evidenceExport';
import { api, readApiJson } from '@/shared/api';
import type { PaperEvidence, PaperEvidenceNote, PaperEvidenceSource } from '@/shared/types';
import { copyTextToClipboard, createUuid } from '@/shared/utils';

const NOTE_CATEGORIES: PaperEvidenceNote['category'][] = ['question', 'method', 'result', 'limitation', 'idea'];
const ACTION = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50';
const NAVIGATION_BUTTON = 'grid size-9 shrink-0 place-items-center rounded-md hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-35';

function normalizeForSearch(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase().trim();
}

function BilingualExcerpt({ text, target }: { text: string; target: 'zh-CN' | 'zh-TW' }) {
  const { t } = useTranslation();
  // Translate independently so a slow model cannot delay the document image.
  const [translation, setTranslation] = useState<string>();
  // Failures preserve the verified source underneath the retry action.
  const [failed, setFailed] = useState(false);
  // A retry starts a fresh translation of the same text.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api.translatePaperExcerpt(text, target, { signal: controller.signal })
      .then(readApiJson<{ data: { text: string } }>)
      .then(({ data }) => {
        if (typeof data?.text !== 'string' || !data.text.trim()) throw new Error('Empty translation');
        if (!controller.signal.aborted) setTranslation(data.text);
      }).catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [text, target, attempt]);

  return <>
    <section className="space-y-2 rounded-xl border border-teal-200/75 bg-teal-50/80 p-3.5 dark:border-teal-900 dark:bg-teal-950/40">
      <h4 className="flex items-center gap-1.5 text-xs font-semibold text-teal-800 dark:text-teal-300">
        <Sparkles className="size-3.5" aria-hidden />{t('papers.citationTranslation')}
      </h4>
      {failed ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-sm text-muted-foreground">{t('papers.citationTranslationError')}</p>
          <button type="button" className={ACTION} onClick={() => { setFailed(false); setAttempt((value) => value + 1); }}>
            {t('papers.reflowRetry')}
          </button>
        </div>
      ) : translation ? <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{translation}</p>
        : <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden />{t('papers.citationTranslating')}
        </p>}
    </section>
    <section className="space-y-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{t('papers.citationOriginal')}</h4>
      <blockquote className="break-words border-l-2 border-teal-500/50 pl-3 text-sm leading-relaxed">{text}</blockquote>
    </section>
  </>;
}

/** Renders the workspace PDF's source, translation, annotation log, and actions. */
export function WorkspaceCitationPanel({ edition, source, evidence, excerpt, comments, page, target, tab, setTab, onNavigate, onDraft }: {
  edition?: string;
  source: PaperEvidenceSource;
  evidence?: PaperEvidence;
  excerpt?: string;
  comments: string[];
  page: number;
  target: 'zh-CN' | 'zh-TW';
  tab: 'citation' | 'notes';
  setTab: (tab: 'citation' | 'notes') => void;
  onNavigate: (note: PaperEvidence) => void;
  onDraft?: (prompt: string) => boolean;
}) {
  const { t } = useTranslation();
  const title = source.path.split('/').pop() ?? source.path;
  const scroll = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const notePosition = useRef<HTMLButtonElement>(null);
  const focusNotePosition = useRef(false);
  // Records are cached in the panel so page navigation need not reload the notebook.
  const [notebook, setNotebook] = useState<{ edition: string; notes: PaperEvidenceNote[] }>();
  // Drafts retain the exact source even if the reader moves to a different page.
  const [noteDraft, setNoteDraft] = useState<{ edition: string; evidence: PaperEvidence }>();
  // Pending storage work prevents repeated writes.
  const [saveState, setSaveState] = useState<'ready' | 'saving' | 'error'>('ready');
  // Reveal a question field inline with the passage the user is asking about.
  const [askOpen, setAskOpen] = useState(false);
  // Feedback is scoped to the action beside the excerpt.
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed' | 'askFailed'>();
  // Keep the filter when a result opens its cited passage and when the list is reopened.
  const [query, setQuery] = useState('');
  // The selected note defines where previous and next navigation start in the filtered list.
  const [selectedNoteId, setSelectedNoteId] = useState<string>();
  const notes = notebook?.edition === edition ? notebook?.notes ?? [] : [];
  const draft = noteDraft?.edition === edition ? noteDraft?.evidence : undefined;
  const terms = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const haystack = normalizeForSearch(text);
    return terms.every((term) => haystack.includes(term));
  };
  const matchingNotes = terms.length > 0 ? notes.filter((note) => matches([
    note.quote ?? '', note.comment, t(`papers.note_${note.category}`), t('papers.notePage', { page: note.page }),
  ].join('\n'))) : notes;
  const matchingComments = terms.length > 0 ? comments.filter(matches) : comments;
  const selectedIndex = matchingNotes.findIndex((note) => note.id === selectedNoteId);
  const selectedNote = matchingNotes[selectedIndex];

  const openNote = (note: PaperEvidenceNote) => {
    if (tab === 'notes') focusNotePosition.current = true;
    setSelectedNoteId(note.id);
    setAskOpen(false);
    setFeedback(undefined);
    onNavigate(note);
  };

  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [tab, page]);

  useEffect(() => {
    if (tab === 'citation' && focusNotePosition.current) {
      focusNotePosition.current = false;
      notePosition.current?.focus({ preventScroll: true });
    }
  }, [tab]);

  useEffect(() => {
    if (!edition) return;
    let active = true;
    void withNotes<PaperEvidenceNote[]>('readonly', (store) => store.index('edition').getAll(edition))
      .then((items) => {
        if (active) setNotebook({ edition, notes: items.sort((a, b) => b.savedAt - a.savedAt) });
      }).catch(() => { if (active) setSaveState('error'); });
    return () => { active = false; };
  }, [edition]);

  return <div className="flex h-full min-h-0 flex-col bg-background">
    <div className="flex shrink-0 gap-1 border-b border-border px-3 pt-1.5">
      <button type="button" aria-pressed={tab === 'citation'} onClick={() => setTab('citation')}
        className="inline-flex min-h-10 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm text-muted-foreground aria-pressed:border-teal-600 aria-pressed:font-semibold aria-pressed:text-foreground">
        <BookOpenText className="size-4" aria-hidden />{t('papers.citationTab')}
      </button>
      <button type="button" aria-pressed={tab === 'notes'} onClick={() => setTab('notes')}
        className="inline-flex min-h-10 items-center gap-1.5 border-b-2 border-transparent px-2 text-sm text-muted-foreground aria-pressed:border-teal-600 aria-pressed:font-semibold aria-pressed:text-foreground">
        <NotebookPen className="size-4" aria-hidden />{t('papers.notebookTab')}
        {notes.length > 0 && <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{notes.length}</span>}
      </button>
    </div>
    {tab === 'notes' && <div className="shrink-0 space-y-1.5 border-b border-border px-3.5 py-2">
      <form role="search" className="relative" onSubmit={(event) => {
        event.preventDefault();
        if (matchingNotes.length > 0) openNote(matchingNotes[0]);
      }}>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input ref={search} type="text" inputMode="search" enterKeyHint="search" value={query}
          aria-label={t('papers.noteSearch')} placeholder={t('papers.noteSearch')} onChange={(event) => setQuery(event.target.value)}
          className="h-10 w-full rounded-md border border-border bg-muted/30 pl-8 pr-10 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary md:text-sm" />
        {query && <button type="button" aria-label={t('papers.clearNoteSearch')} title={t('papers.clearNoteSearch')}
          className={NAVIGATION_BUTTON + ' absolute right-0.5 top-0.5'} onClick={() => { setQuery(''); search.current?.focus(); }}>
          <X className="size-4 text-muted-foreground" aria-hidden />
        </button>}
      </form>
      {terms.length > 0 && <p role="status" className="px-0.5 text-xs text-muted-foreground">
        {t('papers.noteSearchResults', { count: matchingNotes.length })}
      </p>}
    </div>}
    {tab === 'citation' && selectedNote && <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border bg-muted/30 px-2.5 py-0.5">
      <button type="button" className={NAVIGATION_BUTTON} aria-label={t('papers.previousNote')} title={t('papers.previousNote')}
        disabled={selectedIndex === 0} onClick={() => openNote(matchingNotes[selectedIndex - 1])}>
        <ChevronLeft className="size-4" aria-hidden />
      </button>
      <button ref={notePosition} type="button" className="rounded px-2 py-1.5 text-xs font-medium tabular-nums hover:bg-muted"
        title={t('papers.backToNoteList')} onClick={() => setTab('notes')}>
        <span aria-live="polite">{t('papers.notePosition', { current: selectedIndex + 1, count: matchingNotes.length })}</span>
      </button>
      <button type="button" className={NAVIGATION_BUTTON} aria-label={t('papers.nextNote')} title={t('papers.nextNote')}
        disabled={selectedIndex >= matchingNotes.length - 1} onClick={() => openNote(matchingNotes[selectedIndex + 1])}>
        <ChevronRight className="size-4" aria-hidden />
      </button>
    </div>}
    <div ref={scroll} className="min-h-0 flex-1 space-y-4 overflow-auto overscroll-contain p-3.5">
      {tab === 'citation' ? <>
        <div className="text-xs font-medium text-muted-foreground">{t('papers.notePage', { page })}</div>
        {selectedNote?.page === page && <section className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
          <h4 className="text-xs font-medium text-muted-foreground">{t('papers.notebookTab')} · {t(`papers.note_${selectedNote.category}`)}</h4>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{selectedNote.comment}</p>
        </section>}
        {excerpt ? <BilingualExcerpt key={target + excerpt} text={excerpt} target={target} />
          : <p className="text-sm leading-relaxed text-muted-foreground">{t('papers.noCitationText')}</p>}
        {evidence && <div className="flex flex-wrap gap-1.5">
          {edition && <button type="button" className={ACTION} onClick={() => { setNoteDraft({ edition, evidence }); setTab('notes'); }}>
            <NotebookPen className="size-3.5" aria-hidden />{t('papers.addEvidenceNote')}
          </button>}
          <button type="button" className={ACTION} onClick={() => {
            const href = evidenceHref({ ...evidence, source });
            const label = title.replace(/\[|\]/g, '');
            const link = `[${label} · ${t('papers.notePage', { page })}](<${href}>)`;
            void copyTextToClipboard(link).then((ok) => setFeedback(ok ? 'copied' : 'copyFailed'));
          }}>
            {feedback === 'copied' ? <Check className="size-3.5" aria-hidden /> : <Link2 className="size-3.5" aria-hidden />}
            {t(feedback === 'copied' ? 'papers.citationCopied' : 'papers.copyCitation')}
          </button>
          {excerpt && onDraft && <button type="button" className={ACTION} aria-expanded={askOpen}
            onClick={() => setAskOpen((value) => !value)}>
            <Sparkles className="size-3.5" aria-hidden />{t('papers.askAboutExcerpt')}
          </button>}
        </div>}
        {feedback === 'copyFailed' && <p role="status" className="text-sm text-destructive">{t('papers.citationCopyFailed')}</p>}
        {askOpen && excerpt && evidence && onDraft && <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          const question = String(new FormData(event.currentTarget).get('question') ?? '').trim();
          if (!question) return;
          const sent = onDraft([
            '请核对下面这段论文原文及上下文，回答我的阅读问题，并说明证据能支持到什么程度。',
            `问题：${question}`,
            JSON.stringify({ pdf: source.path, ...evidence, excerpt }),
          ].join('\n'));
          setFeedback(sent ? undefined : 'askFailed');
        }}>
          <textarea name="question" aria-label={t('papers.agentQuestion')} placeholder={t('papers.agentQuestion')}
            required maxLength={500} rows={2} className="w-full resize-y rounded-md border border-border bg-background p-2 text-base md:text-sm" />
          <button type="submit" className={ACTION}>{t('papers.agentToChat')}</button>
          {feedback === 'askFailed' && <p role="alert" className="text-sm text-destructive">{t('papers.agentHandoffError')}</p>}
        </form>}
      </> : <>
        {edition && <ZoteroCloudPanel key={edition} paper={{}} notes={notes} workspace={{ ...source, edition }} />}
        {draft && edition && <form className="space-y-2 rounded-xl border border-teal-500/40 bg-muted/40 p-3" onSubmit={(event) => {
          event.preventDefault();
          if (saveState === 'saving') return;
          const fields = new FormData(event.currentTarget);
          const category = fields.get('category') as PaperEvidenceNote['category'];
          const comment = String(fields.get('comment') ?? '').trim();
          if (!comment) return;
          const note: PaperEvidenceNote = { ...draft, id: createUuid(), edition, title, source, category, comment, savedAt: Date.now() };
          setSaveState('saving');
          void withNotes('readwrite', (store) => store.add(note)).then(() => {
            setNotebook((current) => ({ edition, notes: [note, ...(current?.edition === edition ? current.notes : [])] }));
            setNoteDraft(undefined);
            setSaveState('ready');
          }).catch(() => setSaveState('error'));
        }}>
          <p className="text-xs font-medium text-muted-foreground">{t('papers.notePage', { page: draft.page })}</p>
          {draft.quote && <p className="line-clamp-3 text-sm leading-relaxed">{draft.quote}</p>}
          <select name="category" aria-label={t('papers.noteCategory')} defaultValue="method"
            className="min-h-9 w-full rounded-md border border-border bg-background px-2 text-base md:text-sm">
            {NOTE_CATEGORIES.map((category) => <option key={category} value={category}>{t(`papers.note_${category}`)}</option>)}
          </select>
          <textarea name="comment" aria-label={t('papers.noteComment')} placeholder={t('papers.noteComment')} required maxLength={4000}
            rows={3} className="w-full resize-y rounded-md border border-border bg-background p-2 text-base md:text-sm" />
          <div className="flex gap-2">
            <button type="submit" disabled={saveState === 'saving'}
              className="min-h-9 rounded-md bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50">{t('papers.noteSave')}</button>
            <button type="button" disabled={saveState === 'saving'} className={ACTION} onClick={() => setNoteDraft(undefined)}>{t('buttons.cancel')}</button>
          </div>
        </form>}
        {saveState === 'error' && <p role="alert" className="text-sm text-destructive">{t('papers.storageError')}</p>}
        {!draft && (terms.length === 0 ? notes.length === 0 : matchingNotes.length === 0 && matchingComments.length === 0)
          && <p className="text-sm leading-relaxed text-muted-foreground">
            {t(terms.length > 0 ? 'papers.noMatchingNotes' : 'papers.notebookEmpty')}
          </p>}
        {matchingNotes.map((note) => <article key={note.id} className={
          'space-y-2 rounded-xl border p-3 ' + (note.id === selectedNoteId ? 'border-teal-600/60 bg-muted/30' : 'border-border')
        }>
          <button type="button" className="inline-flex items-center gap-1 rounded text-xs font-medium text-teal-700 hover:underline dark:text-teal-300"
            aria-current={note.id === selectedNoteId ? 'true' : undefined} onClick={() => openNote(note)}>
            {t('papers.notePage', { page: note.page })} · {t(`papers.note_${note.category}`)}<ArrowUpRight className="size-3" aria-hidden />
          </button>
          {note.quote && <blockquote className="line-clamp-3 break-words border-l-2 border-border pl-2 text-xs leading-relaxed text-muted-foreground">{note.quote}</blockquote>}
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{note.comment}</p>
          {note.review && <p className="text-xs text-muted-foreground">{t(note.review === 'pending' ? 'papers.agentDraft' : 'papers.agentVerified')}</p>}
        </article>)}
        {matchingComments.length > 0 && <section className="space-y-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><MessageSquare className="size-3.5" aria-hidden />
            {t('papers.pageComments', { count: matchingComments.length })}
          </h4>
          {matchingComments.map((comment) => <p key={comment} className="whitespace-pre-wrap break-words rounded-md border border-border p-2.5 text-sm">{comment}</p>)}
        </section>}
      </>}
    </div>
  </div>;
}
