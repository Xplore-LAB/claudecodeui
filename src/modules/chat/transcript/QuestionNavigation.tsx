import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { ListStart } from 'lucide-react';

import type { ChatMessage, SessionQuestionSummary } from '@/shared/types';
import { cn } from '@/shared/utils';

type QuestionNavigationProps = {
  messages: ChatMessage[];
  scrollContainerRef: RefObject<HTMLDivElement>;
  hasOlderMessages: boolean;
  indexedQuestions?: SessionQuestionSummary[];
  indexStatus?: 'loading' | 'ready' | 'error';
  jumpStatus?: 'idle' | 'loading' | 'error';
  onReloadIndex?: () => void;
  onReveal: (timestamp: string) => Promise<boolean>;
};

/** Shows the questions for ChatMessagesPane in transcript order and follows its scroll position. */
export default function QuestionNavigation({
  messages, scrollContainerRef, hasOlderMessages, indexedQuestions, indexStatus, jumpStatus, onReloadIndex, onReveal,
}: QuestionNavigationProps) {
  const { t } = useTranslation('chat');
  const panelId = useId();
  const navRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const markersRef = useRef<HTMLOListElement>(null);
  // Retains a selected prompt through smooth scrolling and jumps clamped by a transcript edge.
  const selectedQuestion = useRef<{ timestamp: string; requestedAt: number; visible: boolean }>();
  // Remembers whether the compact viewport's question panel was opened.
  const [expanded, setExpanded] = useState(false);
  // The active timestamp follows the transcript's scroll position or a selected question.
  const [activeTimestamp, setActiveTimestamp] = useState<string>();
  const questions = useMemo(() => {
    const byTimestamp = new Map(indexedQuestions?.map((entry) => [entry.timestamp, entry]));
    for (const message of messages) {
      if (message.type !== 'user' || message.isLocalCommand || message.isLocalCommandStdout || message.isCompactSummary) continue;
      const summary = (message.displayText ?? message.content ?? '')
        .replace(/<(cloudcli-[\w-]+|images_input|files_input|environment_context)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/\s+/g, ' ').trim();
      if (summary.startsWith('[dsh-ui reply]')) continue;
      if (!summary && !message.images?.length && !message.files?.length) continue;
      const timestamp = String(message.timestamp);
      byTimestamp.set(timestamp, { timestamp, summary: summary.slice(0, 180) });
    }
    return [...byTimestamp.values()].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
  }, [indexedQuestions, messages]);
  const currentQuestion = questions.find((question) => question.timestamp === activeTimestamp)
    ?? questions[questions.length - 1];

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || questions.length === 0) return;
    const questionTimestamps = new Set(questions.map(({ timestamp }) => timestamp));
    let frame = 0;

    // Prompt wrappers are stable while scrolling. Refresh this index only when rows change.
    let promptRows: HTMLElement[] | undefined;
    const readPosition = () => {
      frame = 0;
      if (!container.clientHeight) return;
      const top = container.getBoundingClientRect().top;
      const focusLine = top + container.clientHeight * 0.55;
      // Lazy message wrappers retain their position even before the prompt mounts.
      const rows = promptRows ??= Array.from(container.querySelectorAll<HTMLElement>('[data-user-prompt]'))
        .filter(({ dataset }) => questionTimestamps.has(dataset.messageTimestamp ?? ''));
      if (rows.length === 0) return;

      const selection = selectedQuestion.current;
      if (selection) {
        const target = rows.find(({ dataset }) => dataset.messageTimestamp === selection.timestamp)?.getBoundingClientRect();
        if (target && target.bottom > top && target.top < top + container.clientHeight) {
          selection.visible = true;
          return;
        }
        if (!selection.visible && performance.now() - selection.requestedAt < 1000) return;
        selectedQuestion.current = undefined;
      }

      let first = 0;
      let last = rows.length;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (rows[middle].getBoundingClientRect().top <= focusLine) first = middle + 1;
        else last = middle;
      }
      const atBottom = container.scrollHeight - container.clientHeight - container.scrollTop < 16;
      const row = rows[atBottom ? rows.length - 1 : Math.max(0, first - 1)];
      setActiveTimestamp(row.dataset.messageTimestamp);
    };

    const scheduleRead = () => {
      if (!frame) frame = window.requestAnimationFrame(readPosition);
    };
    const resumeTracking = () => {
      selectedQuestion.current = undefined;
      scheduleRead();
    };
    const observer = typeof MutationObserver === 'undefined' ? null : new MutationObserver(changes => {
      if (changes.some(change => change.type === 'attributes'
        || [...change.addedNodes, ...change.removedNodes].some(node => node instanceof Element
          && (node.hasAttribute('data-user-prompt') || node.querySelector('[data-user-prompt]'))))) {
        promptRows = undefined;
        scheduleRead();
      }
    });
    observer?.observe(container, { childList: true, subtree: true, attributeFilter: ['data-user-prompt', 'data-message-timestamp'] });
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleRead);
    container.addEventListener('scroll', scheduleRead, { passive: true });
    container.addEventListener('wheel', resumeTracking, { passive: true });
    container.addEventListener('touchmove', resumeTracking, { passive: true });
    container.addEventListener('keydown', resumeTracking);
    resizeObserver?.observe(container);
    if (container.firstElementChild) resizeObserver?.observe(container.firstElementChild);
    scheduleRead();
    return () => {
      container.removeEventListener('scroll', scheduleRead);
      container.removeEventListener('wheel', resumeTracking);
      container.removeEventListener('touchmove', resumeTracking);
      container.removeEventListener('keydown', resumeTracking);
      observer?.disconnect();
      resizeObserver?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [questions, scrollContainerRef]);

  useEffect(() => {
    for (const list of [listRef.current, markersRef.current]) {
      const button = list?.querySelector<HTMLElement>('[aria-current="location"]');
      if (!list || !button || list.clientHeight === 0) continue;
      const { top, bottom } = list.getBoundingClientRect();
      const active = button.getBoundingClientRect();
      // Scroll the navigation itself so the highlighted prompt stays visible.
      if (active.top < top) list.scrollTop += active.top - top;
      else if (active.bottom > bottom) list.scrollTop += active.bottom - bottom;
    }
  }, [currentQuestion?.timestamp, expanded]);

  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !navRef.current?.contains(event.target)) setExpanded(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [expanded]);

  if (questions.length === 0 && (indexStatus === 'ready' || (!hasOlderMessages && !indexStatus))) return null;

  const selectQuestion = async (timestamp: string) => {
    if (!await onReveal(timestamp)) return;
    selectedQuestion.current = { timestamp, requestedAt: performance.now(), visible: false };
    setActiveTimestamp(timestamp);
    if (expanded) {
      setExpanded(false);
      triggerRef.current?.focus({ preventScroll: true });
    }
  };

  return (
    <nav
      ref={navRef}
      aria-label={t('questionNavigation.title')}
      className="chat-question-navigation absolute z-20"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && expanded) {
          event.stopPropagation();
          setExpanded(false);
          triggerRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="chat-question-compact flex w-8 flex-col items-center gap-1" data-expanded={expanded}>
        <button
          ref={triggerRef}
          className="flex min-h-8 w-full flex-col items-center justify-center gap-0.5 rounded-md border bg-background/95 px-1 py-1 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          type="button"
          aria-controls={panelId}
          aria-expanded={expanded}
          title={t('questionNavigation.title')}
          aria-label={t('questionNavigation.title')}
          onClick={() => setExpanded(!expanded)}
        >
          <ListStart size={15} aria-hidden />
          {questions.length > 0 && <span className="text-[10px] leading-3 tabular-nums" aria-hidden>{questions.length}</span>}
        </button>
        {questions.length > 1 && (
          <ol ref={markersRef} className="chat-question-markers max-h-[min(38dvh,14rem)] w-full overflow-y-auto overscroll-contain rounded-md border bg-background/95 py-1">
            {questions.map(({ timestamp, summary }) => {
              const isCurrent = currentQuestion?.timestamp === timestamp;
              const label = summary || t('questionNavigation.attachment');
              return (
                <li key={timestamp}>
                  <button
                    type="button"
                    tabIndex={-1}
                    title={label}
                    aria-label={label}
                    aria-current={isCurrent ? 'location' : undefined}
                    className="group flex h-4 w-full items-center justify-center hover:bg-accent"
                    onClick={() => void selectQuestion(timestamp)}
                  >
                    <span aria-hidden className={cn('h-0.5 rounded-full', isCurrent ? 'w-4 bg-primary' : 'w-2.5 bg-muted-foreground/50 group-hover:bg-primary')} />
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </div>
      <div
        id={panelId}
        data-expanded={expanded}
        className="chat-question-panel rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-sm"
      >
        {(indexStatus === 'loading' || (hasOlderMessages && !indexStatus)) && (
          <p role="status" className="px-2.5 py-1.5 text-xs text-muted-foreground">{t('questionNavigation.loading', 'Loading questions…')}</p>
        )}
        {jumpStatus === 'loading' && <p role="status" className="px-2.5 py-1.5 text-xs text-muted-foreground">{t('session.loading.olderMessages')}</p>}
        {jumpStatus === 'error' && <p role="alert" className="px-2.5 py-1.5 text-xs text-destructive">{t('questionNavigation.jumpError', 'Could not open the question. Select it to retry.')}</p>}
        {indexStatus === 'error' && onReloadIndex && (
          <button
            type="button"
            className="mb-1 w-full rounded-md px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onReloadIndex}
          >
            {t('questionNavigation.retry')}
          </button>
        )}
        <ol ref={listRef} className="max-h-[min(46dvh,19rem)] space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain">
          {questions.map(({ timestamp, summary }) => {
            const isCurrent = currentQuestion?.timestamp === timestamp;
            const label = summary || t('questionNavigation.attachment');
            return (
              <li key={timestamp}>
                <button
                  type="button"
                  title={label}
                  aria-current={isCurrent ? 'location' : undefined}
                  className={cn(
                    'group flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs leading-5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                    isCurrent ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                  onClick={() => void selectQuestion(timestamp)}
                >
                  <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', isCurrent ? 'bg-primary' : 'bg-muted-foreground/30 group-hover:bg-muted-foreground')} />
                  <span className="min-w-0 truncate">{label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>
    </nav>
  );
}
