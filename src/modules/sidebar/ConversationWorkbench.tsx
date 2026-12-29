import { useId } from 'react';
import { ArrowUpRight, RefreshCw, X } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';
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
export default function ConversationWorkbench({
  open, onOpenChange, conversations, total, activeSessions, attentionSessions,
  selectedSessionId, now, loading, loadingMore, hasMore, hasError, onRefresh, onLoadMore, onSelect, t,
}: ConversationWorkbenchProps) {
  const titleId = useId();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent aria-labelledby={titleId} className="flex h-[min(78vh,48rem)] w-[calc(100%-1.5rem)] max-w-5xl flex-col overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-baseline gap-2">
            <DialogTitle id={titleId} className="text-base font-semibold">{t('workbench.title')}</DialogTitle>
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium tabular-nums text-primary" aria-live="polite">{conversations.length} / {total}</span>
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

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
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
            <tbody className="block divide-y md:table-row-group">
              {conversations.map((conversation) => {
                const { title, topic, category, categoryKey } = describeConversation(conversation, t);
                const status = activeSessions.has(conversation.sessionId) ? 'running'
                  : attentionSessions.has(conversation.sessionId) ? 'attention' : 'idle';
                const age = formatCompactAge(conversation.lastActivity, now, t);
                return (
                  <tr key={conversation.sessionId} className={cn('block px-4 py-2 hover:bg-accent/40 md:table-row md:p-0', selectedSessionId === conversation.sessionId && 'bg-accent/50')}>
                    <td className="mb-1 block min-w-0 md:mb-0 md:table-cell md:px-5 md:py-2">
                      <button type="button" onClick={() => onSelect(conversation)} title={title}
                        className="group inline-flex max-w-full items-center gap-1.5 rounded text-left font-medium hover:text-primary focus-visible:ring-2 focus-visible:ring-ring">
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
          {hasError && <p role="alert" className="px-5 py-4 text-sm text-destructive">{t('recent.loadFailed')}</p>}
          {loading && <p role="status" className="px-5 py-4 text-sm text-muted-foreground">{t('recent.loadingMore')}</p>}
        </div>

        {hasMore && <div className="shrink-0 border-t px-4 py-2 text-center">
          <Button type="button" variant="ghost" size="sm" disabled={loading || loadingMore} onClick={onLoadMore}>
            {t(loadingMore ? 'recent.loadingMore' : 'recent.loadMore')}
          </Button>
        </div>}
      </DialogContent>
    </Dialog>
  );
}
