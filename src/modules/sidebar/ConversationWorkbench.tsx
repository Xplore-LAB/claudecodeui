import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, RefreshCw, Search, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { useProjectActivity } from '@/shared/context/SessionProtectionContext';
import { useListMotion } from '@/shared/hooks/useListMotion';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/ui';
import SessionTurnStatus from '@/modules/sidebar/SessionTurnStatus';
import { cn, describeConversation } from '@/shared/utils';
import type { RecentConversationListItem } from '@/shared/types';
import { conversationCategoryColors, formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';

type ConversationWorkbenchProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversations: RecentConversationListItem[];
  total: number;
  activeSessions: ReadonlySet<string>;
  attentionSessions: ReadonlySet<string>;
  selectedSessionId?: string;
  now: Date;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  hasError: boolean;
  onRefresh: () => void;
  onLoadMore: () => void;
  onSelect: (conversation: RecentConversationListItem) => void;
  t: TFunction;
};

/** Sidebar opens this full workbench with the global conversation feed and live activity from the workspace. */
export default function ConversationWorkbench(props: ConversationWorkbenchProps) {
  const titleId = useId();
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent aria-labelledby={titleId} className="flex h-[min(88dvh,48rem)] w-[calc(100%-1.5rem)] max-w-5xl flex-col overflow-hidden">
        <WorkbenchContents {...props} titleId={titleId} />
      </DialogContent>
    </Dialog>
  );
}

const FILTERS = ['all', 'waiting', 'running', 'issues'] as const;

function WorkbenchContents({
  titleId, onOpenChange, conversations, total, activeSessions, attentionSessions,
  selectedSessionId, now, loading, loadingMore, hasMore, hasError, onRefresh, onLoadMore, onSelect, t,
}: ConversationWorkbenchProps & { titleId: string }) {
  // The dialog owns its filters. Closing it returns the sidebar to the original conversation list.
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('all');
  // Search the same titles, projects and topics that the user can see.
  const [query, setQuery] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const { states } = useProjectActivity();
  const search = query.trim().toLowerCase();
  const counts = { all: 0, waiting: 0, running: 0, issues: 0 };
  const visible = conversations.flatMap(conversation => {
    const { sessionId, provider, projectDisplayName } = conversation;
    const info = describeConversation(conversation, t);
    if (search && ![info.title, info.topic, projectDisplayName].some(text => text.toLowerCase().includes(search))) return [];
    // Match SessionTurnStatus precedence even during the transition from running to a permission prompt.
    const outcome = provider === 'codex' || provider === 'acp' ? states.get(sessionId) : undefined;
    const running = activeSessions.has(sessionId) && outcome !== 'action_required';
    const group = outcome === 'action_required' ? 'waiting' : running ? 'running'
      : outcome === 'failed' || outcome === 'interrupted' ? 'issues' : null;
    counts.all++;
    if (group) counts[group]++;
    return filter === 'all' || group === filter ? [{ conversation, info, running }] : [];
  });
  const rows = useListMotion<HTMLTableSectionElement>(JSON.stringify(visible.map(row => row.conversation.sessionId)));
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [filter, search]);

  return (
    <>
      <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-baseline gap-2">
          <DialogTitle id={titleId} className="not-sr-only truncate text-base font-semibold">{t('workbench.title')}</DialogTitle>
          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium tabular-nums text-primary" aria-live="polite">{visible.length} / {total}</span>
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" variant="ghost" size="icon" disabled={loading || loadingMore}
            aria-label={t('tooltips.refresh')} title={t('tooltips.refresh')} onClick={onRefresh}>
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </Button>
          <Button type="button" variant="ghost" size="icon" aria-label={t('workbench.close')} onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="shrink-0 space-y-1.5 border-b px-3 py-2 sm:px-5">
        <div className="relative">
          <Search aria-hidden size={16} className="pointer-events-none absolute left-3 top-3 text-muted-foreground" />
          <Input type="search" aria-label={t('workbench.search')} placeholder={t('workbench.search')}
            className="h-10 pl-9 text-base sm:text-sm" value={query} onChange={event => setQuery(event.target.value)} />
        </div>
        <div className="flex gap-1 overflow-x-auto" role="group" aria-label={t('workbench.status')}>
          {FILTERS.map(key => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
              className="flex h-10 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 text-[13px] text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-[hsl(var(--selected))] aria-pressed:font-medium aria-pressed:text-foreground motion-safe:transition-colors">
              {t(`workbench.filters.${key}`)}
              <span className="text-xs tabular-nums">{counts[key]}</span>
            </button>
          ))}
        </div>
        {hasMore && <p className="text-xs text-muted-foreground">{t('workbench.loadedOnly')}</p>}
      </div>
      <div ref={viewport} data-list-viewport="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <table className="w-full table-fixed text-left text-sm">
          <thead className="sticky top-0 z-10 hidden bg-popover text-xs text-muted-foreground md:table-header-group">
            <tr className="border-b">
              <th scope="col" className="px-5 py-2 font-medium">{t('workbench.conversation')}</th>
              <th scope="col" className="w-36 px-2 py-2 font-medium">{t('workbench.project')}</th>
              <th scope="col" className="w-20 px-2 py-2 font-medium">{t('workbench.category')}</th>
              <th scope="col" className="w-24 px-2 py-2 font-medium">{t('workbench.updated')}</th>
              <th scope="col" className="w-24 px-2 py-2 font-medium">{t('workbench.status')}</th>
            </tr>
          </thead>
          <tbody ref={rows} className="relative block divide-y md:table-row-group">
            {visible.map(({ conversation, info, running }) => {
              const { title, topic, category, categoryKey } = info;
              const status = running ? 'running' : attentionSessions.has(conversation.sessionId) ? 'attention' : 'idle';
              const age = formatCompactAge(conversation.lastActivity, now, t);
              return (
                <tr key={conversation.sessionId} data-motion-id={conversation.sessionId} className={cn('relative block px-4 py-2 hover:bg-accent/40 md:table-row md:p-0', selectedSessionId === conversation.sessionId && 'bg-accent/50')}>
                  <td className="mb-1 block min-w-0 md:mb-0 md:table-cell md:px-5 md:py-2">
                    <button type="button" onClick={() => onSelect(conversation)} title={title}
                      aria-current={selectedSessionId === conversation.sessionId ? 'page' : undefined}
                      className="group inline-flex max-w-full items-center gap-1.5 rounded text-left font-medium after:absolute after:inset-0 after:content-[''] hover:text-primary focus-visible:ring-2 focus-visible:ring-ring md:after:hidden">
                      <span className="truncate">{title}</span>
                      <ArrowUpRight aria-hidden size={13} className="shrink-0 text-muted-foreground group-hover:text-primary" />
                    </button>
                    {topic && <p className="truncate text-xs text-muted-foreground" title={topic}>{topic}</p>}
                  </td>
                  <td className="mr-2 inline-block max-w-[42%] truncate align-middle text-xs text-muted-foreground md:mr-0 md:table-cell md:max-w-none md:px-2" title={conversation.projectDisplayName}>{conversation.projectDisplayName}</td>
                  <td className="mr-2 inline-block align-middle md:mr-0 md:table-cell md:px-2">
                    <span className={cn("rounded px-1.5 py-0.5 text-xs", conversationCategoryColors[categoryKey])}>{category}</span>
                  </td>
                  <td className="mr-2 inline-block align-middle text-xs text-muted-foreground md:mr-0 md:table-cell md:px-2">
                    {conversation.lastActivity && <time dateTime={conversation.lastActivity} title={new Date(conversation.lastActivity).toLocaleString()}>{age}</time>}
                  </td>
                  <td className="inline-block align-middle md:table-cell md:px-2">
                    {conversation.provider === 'codex' || conversation.provider === 'acp' ? (
                      <SessionTurnStatus sessionId={conversation.sessionId} running={status === 'running'}
                        attention={status === 'attention'} showLabel t={t} />
                    ) : (
                      <span className={cn('inline-flex items-center gap-1 text-xs', status === 'idle' ? 'text-muted-foreground' : 'text-foreground')}>
                        <span aria-hidden className={cn('h-1.5 w-1.5 rounded-full', status === 'running' ? 'bg-emerald-500' : status === 'attention' ? 'bg-amber-500' : 'bg-muted-foreground/40')} />
                        {t(`workbench.${status}`)}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && !hasError && conversations.length === 0 && <p className="px-5 py-6 text-sm text-muted-foreground">{t('recent.emptyTitle')}</p>}
        {!loading && !hasError && conversations.length > 0 && !visible.length && (
          <div role="status" className="px-4 py-6 text-center text-sm text-muted-foreground">
            <p>{t('workbench.noMatches')}</p>
            <Button type="button" variant="ghost" onClick={() => { setFilter('all'); setQuery(''); }}>{t('workbench.clear')}</Button>
          </div>
        )}
        {hasError && <p role="alert" className="px-5 py-4 text-sm text-destructive">{t('recent.loadFailed')}</p>}
        {loading && <p role="status" className="px-5 py-4 text-sm text-muted-foreground">{t('recent.loadingMore')}</p>}
      </div>

      {hasMore && <div className="shrink-0 border-t px-4 py-2 text-center">
        <Button type="button" variant="ghost" size="sm" disabled={loading || loadingMore} onClick={onLoadMore}>
          {t(loadingMore ? 'recent.loadingMore' : 'recent.loadMore')}
        </Button>
      </div>}
    </>
  );
}
