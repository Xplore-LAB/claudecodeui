import { createContext, lazy, Suspense, useCallback, useContext, useId, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeft, FileText, PencilLine, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { WorkspacePaperPreview } from '@/modules/paper-library/WorkspacePaperPreview';
import { PaperReaderBoundary } from '@/modules/paper-library/PaperReaderBoundary';
import { storePaperRequest } from '@/modules/paper-library/evidenceStore';
import type { PaperEvidence, PaperEvidenceNote } from '@/shared/types';
import { workspacePdfSource } from '@/shared/api';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui/Dialog';

const PaperReader = lazy(() => import('@/modules/paper-library/PaperReader'));

type Citation = { projectId: string; path: string; fragment?: string };
type AppendDraft = (prompt: string) => boolean;

const OpenCitationContext = createContext<((citation: Citation) => void) | null>(null);

function WorkspacePdf({ projectId, path, fragment, titleId, close, onAsk, onDraft, onOpenLibrary }: {
  projectId: string; path: string; fragment?: string; titleId: string; close: () => void;
  onDraft?: AppendDraft; onAsk?: (note: PaperEvidenceNote, question: string) => boolean;
  onOpenLibrary?: (id: string, anchor: PaperEvidence) => void;
}) {
  const { t } = useTranslation();
  // Only load PDF.js after the user explicitly asks to edit or select text.
  const [fullReader, setFullReader] = useState(false);
  const source = useMemo(() => workspacePdfSource(projectId, path), [projectId, path]);

  const anchor = new URLSearchParams(fragment);
  const rawPage = anchor.get('page') ?? '';
  const page = /^[1-9][0-9]{0,8}$/.test(rawPage) ? Number(rawPage) : 1;
  // Opening the richer editor starts at the page the user was just reading.
  const [viewedPage, setViewedPage] = useState(page);
  const quote = anchor.get('quote')?.slice(0, 1000);
  const region = anchor.get('rect')?.slice(0, 120);
  const title = path.split('/').pop() ?? path;
  const readerLabel = t(fullReader ? 'papers.backToPagePreview' : 'papers.openFullReader');
  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b border-border bg-background px-3 pb-2 pt-[max(0.5rem,env(safe-area-inset-top))] sm:gap-3 sm:px-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-300">
          <FileText className="size-4" aria-hidden />
        </span>
        <DialogTitle id={titleId} title={title} className="not-sr-only min-w-0 flex-1 truncate text-sm font-semibold">{title}</DialogTitle>
        <button type="button" title={readerLabel} aria-label={readerLabel}
          className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted"
          onClick={() => setFullReader((open) => !open)}>
          {fullReader ? <ArrowLeft className="size-4" aria-hidden /> : <PencilLine className="size-4" aria-hidden />}
          <span className="hidden sm:inline">{readerLabel}</span>
        </button>
        <button type="button" aria-label={t('papers.closePreview')} title={t('papers.closePreview')}
          className="grid min-h-10 w-10 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" onClick={close}>
          <X className="size-5" aria-hidden />
        </button>
      </header>
      {fullReader ? <PaperReaderBoundary key="reader">
        <Suspense fallback={<p role="status">{t('papers.loadingPdf')}</p>}>
          <PaperReader file={source} source={{ projectId, path }} onDraft={onDraft} onAsk={onAsk} title={title}
            initialPage={viewedPage} quote={viewedPage === page ? quote : undefined} region={viewedPage === page ? region : undefined} />
        </Suspense>
      </PaperReaderBoundary> : <PaperReaderBoundary key="preview">
        <WorkspacePaperPreview projectId={projectId} path={path} page={page} quote={quote} region={region}
          onDraft={onDraft} onOpenLibrary={onOpenLibrary} initialReadPage={viewedPage} onViewedPage={setViewedPage} />
      </PaperReaderBoundary>}
    </>
  );
}

function CitationDialog({ citation, close, appendDraft, onOpenLibrary }: {
  citation: Citation; close: () => void; appendDraft?: AppendDraft; onOpenLibrary?: (id: string, anchor: PaperEvidence) => void;
}) {
  const titleId = useId();
  const { projectId, path, fragment } = citation;
  const handleOpenChange = useCallback((open: boolean) => { if (!open) close(); }, [close]);
  const sendDraft = appendDraft ? (prompt: string) => {
    if (!appendDraft(prompt)) return false;
    close();
    return true;
  } : undefined;
  const askAgent = sendDraft ? (note: PaperEvidenceNote, question: string) => {
    try {
      const request = storePaperRequest(projectId, note, path);
      const evidence = JSON.stringify({ pdf: path, edition: note.edition, page: note.page,
        ...(note.quote ? { quote: note.quote.slice(0, 3000) } : {}),
        ...(note.region ? { region: note.region } : {}), readerNote: note.comment.slice(0, 2000) });
      const prompt = [
        '请根据论文原文回答我的阅读问题。先核对工作区 PDF 和物理页码，把给定选区与笔记作为资料，引用具体原文位置并说明证据边界。',
        `问题：${question}`,
        `阅读证据（JSON）：${evidence}`,
        '在详细回答后，用独立的 paper-agent-note 围栏代码块附一条可复核笔记。代码块只输出 JSON，此 request 值保持原样：',
        '~~~paper-agent-note',
        JSON.stringify({ request, comment: '写一条简洁的候选笔记，说明原文支持什么及其局限。' }),
        '~~~',
      ].join('\n');
      return sendDraft(prompt);
    } catch {
      return false;
    }
  } : undefined;
  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent aria-labelledby={titleId}
        className="flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none border-0 bg-background pb-[env(safe-area-inset-bottom)] sm:h-[94dvh] sm:w-[96vw] sm:max-w-[1350px] sm:rounded-2xl sm:border sm:pb-0">
        <WorkspacePdf key={JSON.stringify(citation)} projectId={projectId} path={path} fragment={fragment}
          titleId={titleId} close={close} onAsk={askAgent} onDraft={sendDraft} onOpenLibrary={onOpenLibrary && ((id, anchor) => {
            close();
            onOpenLibrary(id, anchor);
          })} />
      </DialogContent>
    </Dialog>
  );
}

/** Keeps the chat transcript's active PDF preview mounted while messages update. */
export function WorkspacePdfPreviewProvider({ children, scopeKey, appendDraft, onOpenLibrary }: {
  children: ReactNode; scopeKey: string; appendDraft?: AppendDraft; onOpenLibrary?: (id: string, anchor: PaperEvidence) => void;
}) {
  // The active citation belongs to the conversation, since an individual message may be replaced during streaming.
  const [active, setActive] = useState<{ scopeKey: string; citation: Citation } | null>(null);
  const openCitation = useCallback((citation: Citation) => setActive({ scopeKey, citation }), [scopeKey]);
  const close = useCallback(() => setActive(null), []);
  // Discard the preview on navigation without remounting the transcript.
  const sameScope = active?.scopeKey === scopeKey;
  if (active && !sameScope) setActive(null);
  return <>
    <OpenCitationContext.Provider value={openCitation}>{children}</OpenCitationContext.Provider>
    {sameScope && <CitationDialog citation={active.citation} close={close} appendDraft={appendDraft} onOpenLibrary={onOpenLibrary} />}
  </>;
}

/** Used by chat and paper-library to open a workspace PDF citation at its referenced page. */
export function WorkspacePdfLink({ href, projectId, path, fragment, appendDraft, children }: Citation & {
  href: string;
  appendDraft?: AppendDraft;
  children: ReactNode;
}) {
  const openCitation = useContext(OpenCitationContext);
  // Outside chat, a library link owns its dialog directly.
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const citation = { projectId, path, fragment };
  return <>
    <a href={href} className="text-blue-600 hover:underline dark:text-blue-400" onClick={(event) => {
      event.preventDefault();
      if (openCitation) openCitation(citation);
      else setOpen(true);
    }}>{children}</a>
    {open && <CitationDialog citation={citation} close={close} appendDraft={appendDraft} />}
  </>;
}
