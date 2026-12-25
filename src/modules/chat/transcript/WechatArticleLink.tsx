import DOMPurify from 'dompurify';
import { ArrowUpRight, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import { Button, Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';

type Article = { title: string; author: string; html: string };
type LoadState = { status: 'loading' | 'error' } | { status: 'ready'; article: Article };

function ArticleReader({ url }: { url: string }) {
  const { t } = useTranslation('chat');
  // Keep the panel's loading and response states independent of the transcript.
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  // A retry starts a new request with its own cancellation signal.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    api.wechatArticle(url, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Article preview unavailable');
        const article: Article = await response.json();
        if (typeof article.title !== 'string' || typeof article.author !== 'string' || typeof article.html !== 'string') {
          throw new Error('Article preview unavailable');
        }
        if (request.signal.aborted) return;
        // The API emits an allowlisted fragment. Sanitize again at the DOM boundary.
        const html = DOMPurify.sanitize(article.html, {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ['form', 'style'],
          FORBID_ATTR: ['class', 'id', 'name', 'srcset', 'style'],
          ADD_ATTR: ['decoding', 'loading', 'referrerpolicy', 'target'],
        });
        setState({ status: 'ready', article: { ...article, html } });
      })
      .catch(() => {
        if (!request.signal.aborted) setState({ status: 'error' });
      });
    return () => request.abort();
  }, [url, attempt]);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(2rem,env(safe-area-inset-bottom))]" tabIndex={0}>
      {state.status === 'loading' && (
        <p role="status" className="px-5 py-14 text-center text-sm text-muted-foreground">{t('wechatArticle.loading')}</p>
      )}
      {state.status === 'error' && (
        <div className="flex flex-col items-center gap-4 px-5 py-14 text-center text-sm">
          <p role="status">{t('wechatArticle.error')}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setState({ status: 'loading' });
              setAttempt((current) => current + 1);
            }}
          >
            {t('wechatArticle.retry')}
          </Button>
        </div>
      )}
      {state.status === 'ready' && (
        <article role="document" aria-label={state.article.title} lang="zh" className="mx-auto max-w-3xl px-5 pb-8 pt-7 sm:px-8 sm:pt-12">
          <header className="mb-8 border-b border-border pb-5">
            <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{state.article.title}</h1>
            {state.article.author && <p className="mt-3 text-sm text-muted-foreground">{state.article.author}</p>}
          </header>
          <div
            className="prose max-w-none break-words dark:prose-invert [&_img]:mx-auto [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-sm [&_table]:block [&_table]:overflow-x-auto"
            dangerouslySetInnerHTML={{ __html: state.article.html }}
          />
        </article>
      )}
    </div>
  );
}

/** Used by chat Markdown to open an article above the message stream. */
export function WechatArticleLink({ url, children }: { url: string; children: ReactNode }) {
  const { t } = useTranslation('chat');
  const readerId = useId();
  // Load only an article explicitly opened from a visible message.
  const [open, setOpen] = useState(false);

  return (
    <span>
      <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline dark:text-blue-400">
        {children}
      </a>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? readerId : undefined}
          className="ml-2 inline-flex items-center rounded border border-border px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
        >
          {t('wechatArticle.open')}
        </DialogTrigger>
        <DialogContent
          id={readerId}
          aria-labelledby={`${readerId}-title`}
          wrapperClassName="z-[100]"
          animationClassName="motion-safe:animate-bottom-sheet-content-show"
          className="inset-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 bg-background text-foreground shadow-none"
        >
          <DialogTitle id={`${readerId}-title`}>{t('wechatArticle.reader')}</DialogTitle>
          <div className="shrink-0 border-b border-border bg-background pt-[env(safe-area-inset-top)]">
            <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 py-2 sm:px-8">
              <Button type="button" size="sm" variant="ghost" className="order-2" onClick={() => setOpen(false)}>
                <X aria-hidden="true" />
                {t('wechatArticle.close')}
              </Button>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="order-1 inline-flex min-h-9 items-center gap-1.5 rounded px-1 text-sm text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t('wechatArticle.original')}
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </a>
            </div>
          </div>
          <ArticleReader url={url} />
        </DialogContent>
      </Dialog>
    </span>
  );
}
