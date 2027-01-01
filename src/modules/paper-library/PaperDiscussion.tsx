import { useId, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { paperReference } from '@/modules/paper-library/utils/shelf';
import type { PaperLibraryEntry } from '@/shared/types';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';

/** The shelf and reader stage a question in the current chat without submitting it. */
export function PaperDiscussion({ papers, page, onDraft, onClose, target }: {
  papers: PaperLibraryEntry[]; page?: number; onDraft: (text: string) => boolean; onClose: () => void; target?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const compare = papers.length === 2;
  const local = papers.some(entry => Boolean(entry.file));
  // Users can refine the suggested question before handing it to their current composer.
  const [question, setQuestion] = useState(t(compare ? 'shelf.comparePrompt' : page ? 'shelf.explainPrompt' : 'shelf.methodPrompt'));
  // Leave the question intact if the destination is being edited or is not ready yet.
  const [failed, setFailed] = useState(false);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent aria-labelledby={id} className="max-h-[88dvh] overflow-y-auto rounded-3xl p-4 max-sm:bottom-0 max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(16px,env(safe-area-inset-bottom))] sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <DialogTitle id={id} className="not-sr-only text-base font-semibold">{t(compare ? 'shelf.compare' : 'shelf.ask')}</DialogTitle>
        <button className="work-control -mr-2 w-11" aria-label={t('buttons.close')} onClick={onClose}><X size={18} /></button>
      </div>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!question.trim()) return;
        const prompt = [question.trim(), t('shelf.materials'), ...papers.map(entry => JSON.stringify(paperReference(entry, page)))];
        if (local) prompt.push(t('shelf.missing'));
        if (!onDraft(prompt.join('\n'))) setFailed(true);
      }}>
        <ol className="divide-y rounded-2xl bg-muted/60 px-3 text-sm">
          {papers.map(entry => <li key={entry.id} className="py-2 [overflow-wrap:anywhere]">
            <div className="font-medium">{entry.title}</div>
            <p className="mt-0.5 text-xs text-muted-foreground">{entry.workspace?.path ?? entry.doi ?? t('shelf.sourceLocal')}
              {page && ' · ' + t('papers.notePage', { page })}</p>
          </li>)}
        </ol>
        {!compare && page && <div className="flex flex-wrap gap-2">
          {(['explain', 'method'] as const).map(key => <button key={key} type="button" className="work-control border px-3 text-sm"
            onClick={() => setQuestion(t('shelf.' + key + 'Prompt'))}>{t('shelf.' + key)}</button>)}
        </div>}
        <textarea value={question} aria-label={t('shelf.question')} rows={3} onChange={event => setQuestion(event.target.value)}
          className="block w-full resize-y rounded-xl border bg-background p-3 text-base md:text-sm" />
        <p className="text-xs text-muted-foreground">{t(local ? 'shelf.localHint' : 'shelf.sourceHint')}</p>
        {target && <p className="truncate text-xs text-muted-foreground">{t('tabs.chat')} · {target}</p>}
        {failed && <p role="alert" className="text-sm text-destructive">{t('shelf.failed')}</p>}
        <button className="shelf-primary w-full" disabled={!question.trim()}>{t('shelf.draft')}<ArrowUpRight size={17} /></button>
      </form>
    </DialogContent>
  </Dialog>;
}
