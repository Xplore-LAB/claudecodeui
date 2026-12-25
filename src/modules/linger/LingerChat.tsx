import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FormEvent } from 'react';
import { Bot, Send, UserRound } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { api, readApiJson } from '@/shared/api';
import { Button } from '@/shared/ui';
import { useLingerRequest } from '@/modules/linger/hooks/useLingerRequest';

type LingerMessage = {
  id: string;
  author: { display_name: string; kind: string };
  raw_message: string;
  created_at: string;
  attachments?: { id: string; document_id: string; filename: string; available: boolean }[];
};

type Run = { run_id: string; status: string; replied?: boolean; agent: { display_name: string } };

/** Used by LingerPage to read and send real messages in the selected Linger Room. */
export function LingerChat({ room, onOpenDocument }: { room: string; onOpenDocument: (id: string) => void }) {
  const { t, i18n } = useTranslation('common', { keyPrefix: 'linger' });
  const loadMessages = useCallback((signal: AbortSignal) => api.linger.messages(room, { signal }), [room]);
  const loadRuns = useCallback((signal: AbortSignal) => api.linger.runStatuses(room, { signal }), [room]);
  const messages = useLingerRequest<{ items: LingerMessage[] }>(loadMessages, 2200);
  const runs = useLingerRequest<{ items: Run[] }>(loadRuns, 3300);
  // Retain the user's unsent room message until the server acknowledges it.
  const [draft, setDraft] = useState('');
  // Keep the requested delivery behavior visible before adding it to the outgoing text.
  const [visibleReply, setVisibleReply] = useState(true);
  // Prevent duplicate concurrent submissions and expose a failure without discarding the draft.
  const [submission, setSubmission] = useState<{ sending: boolean; error?: string }>({ sending: false });
  const pending = useRef<{ text: string; key: string } | undefined>(undefined);
  const transcript = useRef<HTMLDivElement>(null);
  const followTranscript = useRef(true);
  const lastMessageId = messages.data?.items[messages.data.items.length - 1]?.id;
  const sending = useRef(false);

  useEffect(() => {
    const panel = transcript.current;
    if (panel && followTranscript.current) panel.scrollTop = panel.scrollHeight;
  }, [lastMessageId]);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = draft.trim();
    if (!input || sending.current) return;
    const text = visibleReply ? `${input}\n\nUse the message send tool to post your answer in this conversation.` : input;
    if (pending.current?.text !== text) {
      const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
      pending.current = { text, key };
    }

    sending.current = true;
    setSubmission({ sending: true });
    try {
      await readApiJson(await api.linger.send(room, text, pending.current.key));
      pending.current = undefined;
      setDraft('');
      messages.refresh();
      runs.refresh();
      followTranscript.current = true;
      setSubmission({ sending: false });
    } catch (error) {
      setSubmission({ sending: false, error: error instanceof Error ? error.message : t('sendFailed') });
    } finally {
      sending.current = false;
    }
  }

  const active = runs.data?.items.filter(run => run.status === 'active' && !run.replied) ?? [];

  return (
    <div className="flex min-h-[64vh] min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card">
      <div ref={transcript} className="flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-6" style={{ maxHeight: '64vh' }}
        onScroll={event => {
          const panel = event.currentTarget;
          followTranscript.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80;
        }}>
        {messages.error && <p role="alert" className="text-sm text-destructive">{messages.error}</p>}
        {!messages.data && !messages.error && <p role="status" className="text-sm text-muted-foreground">{t('loadingMessages')}</p>}
        {messages.data?.items.length === 0 && <p className="text-sm text-muted-foreground">{t('emptyConversation')}</p>}
        {messages.data?.items.map(message => {
          const human = message.author.kind === 'human';
          const attachments = message.attachments?.filter(attachment => attachment.available) ?? [];
          return (
            <article key={message.id} className="flex gap-3">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${human ? 'bg-muted text-muted-foreground' : 'bg-teal-500/15 text-teal-700 dark:text-teal-300'}`}>
                {human ? <UserRound className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-baseline gap-2">
                  <span className="text-sm font-medium">{message.author.display_name}</span>
                  <time className="text-xs text-muted-foreground" dateTime={message.created_at}>{new Date(message.created_at).toLocaleString(i18n.resolvedLanguage)}</time>
                </div>
                <div className="break-words text-sm leading-relaxed [&_a]:text-teal-700 [&_a]:underline dark:[&_a]:text-teal-300 [&_pre]:overflow-x-auto">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.raw_message}</ReactMarkdown>
                </div>
                {attachments.map(attachment => (
                  <Button key={attachment.id} size="sm" variant="outline" type="button"
                    className="mr-2 mt-2" onClick={() => onOpenDocument(attachment.document_id)}>
                    {attachment.filename || t('openDocument')}
                  </Button>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      <form onSubmit={send} className="shrink-0 space-y-2 border-t border-border p-3 sm:p-4">
        {active.length > 0 && <p role="status" className="text-xs text-teal-700 dark:text-teal-300">{t('agentWorking', { agents: active.map(run => run.agent.display_name).join(', ') })}</p>}
        {submission.error && <p role="alert" className="text-xs text-destructive">{submission.error}</p>}
        <div className="flex items-end gap-2">
          <textarea aria-label={t('message')} placeholder={t('composerPlaceholder')} value={draft}
            onChange={event => setDraft(event.target.value)} disabled={submission.sending}
            maxLength={16000} rows={2} className="min-w-0 flex-1 resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          <Button type="submit" disabled={!draft.trim() || submission.sending} className="gap-2">
            <Send className="h-4 w-4" />{t('send')}
          </Button>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={visibleReply} onChange={event => setVisibleReply(event.target.checked)} disabled={submission.sending} />
          {t('requestReply')}
        </label>
      </form>
    </div>
  );
}
