import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readPaperRequest, withNotes } from '@/modules/paper-library/evidenceStore';
import { WorkspacePdfLink } from '@/modules/paper-library/WorkspacePdfLink';
import type { PaperEvidenceNote } from '@/shared/types';

function parseResponse(source: string): { request: string; comment: string } | null {
  if (source.length > 10000) return null;
  try {
    const value = JSON.parse(source);
    const comment = typeof value?.comment === 'string' ? value.comment.trim() : '';
    return typeof value?.request === 'string' && comment && comment.length <= 4000
      ? { request: value.request, comment } : null;
  } catch {
    return null;
  }
}

/** Used by assistant chat to turn a response linked to a reading request into a pending note. */
export function PaperAgentNote({ projectId, source }: { projectId: string; source: string }) {
  const { t } = useTranslation();
  // The response remains in chat if persistence fails, and can be retried.
  const [state, setState] = useState<'ready' | 'saving' | 'saved' | 'error'>('ready');
  const response = parseResponse(source);
  const request = response && readPaperRequest(projectId, response.request);
  if (!response || !request) return null;
  const { note, path } = request;
  const fragment = new URLSearchParams({ page: String(note.page) });
  if (note.quote) fragment.set('quote', note.quote);
  if (note.region) fragment.set('rect', note.region);
  const link = path + '#' + fragment;
  return (
    <section className="my-2 space-y-2 rounded-md border border-border bg-background p-3 text-sm">
      <strong>{t('papers.agentDraft')}</strong>
      <p className="whitespace-pre-wrap">{response.comment}</p>
      <div className="flex flex-wrap items-center gap-2">
        <WorkspacePdfLink href={link} projectId={projectId} path={path} fragment={String(fragment)}>
          {note.title} · {t('papers.notePage', { page: note.page })}
        </WorkspacePdfLink>
        <button type="button" className="rounded border border-border px-2 py-1" disabled={state === 'saved' || state === 'saving'}
          onClick={() => {
            const pending: PaperEvidenceNote = { ...note, id: 'agent-' + response.request, savedAt: Date.now(),
              comment: response.comment, review: 'pending', source: { projectId, path } };
            setState('saving');
            // An existing reviewed note must survive subsequent clicks on the same response.
            void withNotes<PaperEvidenceNote | undefined>('readonly', (store) => store.get(pending.id))
              .then((existing) => existing ? undefined : withNotes('readwrite', (store) => store.add(pending)))
              .then(() => setState('saved')).catch(() => setState('error'));
          }}>{t(state === 'saved' ? 'papers.agentSaved' : 'papers.agentSave')}</button>
      </div>
      {state === 'error' && <p role="alert">{t('papers.storageError')}</p>}
    </section>
  );
}
