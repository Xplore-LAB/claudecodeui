import { useTranslation as useUiTranslation } from 'react-i18next';
import { ListFilter, MessageSquare } from 'lucide-react';
import type { MouseEvent } from 'react';
import type { TFunction } from 'i18next';

import { useProjectActivity } from '@/shared/context/SessionProtectionContext';
import { useListMotion } from '@/shared/hooks/useListMotion';
import { Button, LLMProviderLogo, Tooltip } from '@/shared/ui';
import SessionTurnStatus from '@/modules/sidebar/SessionTurnStatus';
import { cn, describeConversation, getSessionRecentTopic } from '@/shared/utils';
import type { ProjectSession, RecentConversationListItem, SessionRowActions } from '@/shared/types';
import { formatCompactAge } from '@/modules/sidebar/utils/sidebarProjectFormatting';
import SessionOptions from '@/modules/sidebar/SessionOptions';
import SessionProcessingIndicator from '@/modules/sidebar/SessionProcessingIndicator';

type SidebarRecentConversationsProps = {
  conversations: RecentConversationListItem[];
  total: number;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  hasError: boolean;
  selectedSession: ProjectSession | null;
  currentTime: Date;
  /**
   * The same row state and callbacks the Projects list hands its rows, so a
   * conversation can be renamed, copied, forked or archived from here too.
   */
  sessionActions: SessionRowActions;
  onConversationSelect: (
    projectId: string | null,
    sessionId: string,
    provider: string,
  ) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onOpenWorkbench?: () => void;
  t: TFunction;
};

function RecentConversationSkeleton() {
  const { t: tUi } = useUiTranslation('common');

  return (
    <div className="space-y-1 px-1" aria-label={tUi('interfaceText.loadingRecentConversations_5d35a', { defaultValue: "Loading recent conversations" })}>
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="flex items-center gap-2 rounded-lg px-2 py-2.5">
          <div className="h-7 w-7 animate-pulse rounded-md bg-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-3 animate-pulse rounded bg-muted" style={{ width: `${72 - index * 3}%` }} />
            <div className="h-2.5 w-1/2 animate-pulse rounded bg-muted/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Rendered by SidebarContent in the recents search mode to list recently active sessions across all projects. */
export default function SidebarRecentConversations({
  conversations,
  total,
  hasMore,
  isLoading,
  isLoadingMore,
  hasError,
  selectedSession,
  currentTime,
  sessionActions,
  onConversationSelect,
  onLoadMore,
  onRetry,
  onOpenWorkbench,
  t,
}: SidebarRecentConversationsProps) {
  const { focus, states } = useProjectActivity();
  const focusBySession = new Map(focus.map(item => [item.id, item]));
  const rowsRef = useListMotion<HTMLDivElement>(JSON.stringify(conversations.slice(0, 40).map(row => row.sessionId)));
  if (isLoading && conversations.length === 0) {
    return <RecentConversationSkeleton />;
  }

  if (hasError && conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {t('recent.loadFailed', 'Could not load recent conversations')}
        </p>
        <Button variant="ghost" size="sm" className="mt-2" onClick={onRetry}>
          {t('buttons.retry', { ns: 'common', defaultValue: 'Try again' })}
        </Button>
      </div>
    );
  }

  if (conversations.length === 0) {
    return (
      <div className="px-4 py-10 text-center">
        <MessageSquare className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
        <p className="text-sm font-medium text-foreground">
          {t('recent.emptyTitle', 'No conversations yet')}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('recent.emptyDescription', 'Your most recently updated conversations will appear here.')}
        </p>
      </div>
    );
  }

  return (
    <div className="px-1" data-testid="recent-conversations-list">
      <div className="flex items-center gap-1.5 px-2 py-0.5">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t('recent.title', 'Recent conversations')}
        </span>
        <span className="rounded-full bg-primary/10 px-1.5 text-[10px] font-medium tabular-nums text-primary">{total}</span>
        {onOpenWorkbench && <button type="button" aria-haspopup="dialog" onClick={onOpenWorkbench}
          className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-medium text-foreground hover:bg-accent">
          <ListFilter size={14} aria-hidden />{t('workbench.title')}
        </button>}
      </div>

      <div ref={rowsRef} className="relative space-y-0.5" data-recent-rows="">
        {conversations.map((conversation) => {
          const { title, topic: savedTopic, category } = describeConversation(conversation, t);
          const isSelected = String(selectedSession?.id ?? '') === conversation.sessionId;
          const activity = focusBySession.get(conversation.sessionId);
          const queued = activity?.queued ?? 0;
          const age = formatCompactAge(conversation.lastActivity, currentTime, t);
          const hasBackgroundWork = sessionActions.backgroundSessionIds.has(conversation.sessionId);
          const showTurnState = (conversation.provider === 'codex' || conversation.provider === 'acp') && !hasBackgroundWork;
          const isProcessing = sessionActions.activeSessions.has(conversation.sessionId) && !hasBackgroundWork;
          // Codex updates the saved summary only after a successful turn.
          const outcome = states.get(conversation.sessionId);
          const preview = isProcessing || outcome === 'action_required' ? getSessionRecentTopic(activity?.progress) : '';
          const liveTopic = preview === title ? '' : preview;
          const topic = liveTopic || savedTopic;
          const previousTurn = !liveTopic && conversation.provider === 'codex'
            && (isProcessing || outcome === 'action_required' || outcome === 'failed' || outcome === 'interrupted');
          const showAttentionIndicator =
            sessionActions.attentionSessionIds.has(conversation.sessionId) && !isSelected;
          // Resolved per row so a keystroke in one rename does not redraw the rest.
          const rename = sessionActions.activeRename;
          const sessionRename =
            rename?.target === 'session' && rename.id === conversation.sessionId ? rename : null;

          const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
              return;
            }
            event.preventDefault();
            onConversationSelect(
              conversation.projectId,
              conversation.sessionId,
              conversation.provider,
            );
          };

          return (
            <div key={conversation.sessionId} data-session-id={conversation.sessionId} data-motion-id={conversation.sessionId} className="group relative">
              {!showTurnState && showAttentionIndicator && (
                <div className="absolute left-0 top-1/2 -translate-x-1 -translate-y-1/2 transform">
                  <Tooltip
                    content={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                    position="right"
                  >
                    <div
                      role="status"
                      aria-label={t('tooltips.attentionRequiredIndicator', { defaultValue: 'Session needs attention' })}
                      className="h-2 w-2 animate-pulse rounded-full bg-amber-500"
                    />
                  </Tooltip>
                </div>
              )}

              <a
                href={`/session/${conversation.sessionId}`}
                onClick={handleClick}
                aria-current={isSelected ? 'page' : undefined}
                data-testid="recent-conversation-row"
                className={cn(
                  'recent-session-row block min-w-0 rounded-xl text-left transition-colors',
                  isSelected
                    ? 'bg-primary/10 text-foreground'
                    : 'text-foreground hover:bg-accent/60',
                )}
              >
                <span className="recent-heading flex min-w-0 items-center">
                  <span className="sr-only">{category}</span>
                  <span className="recent-title min-w-0 truncate" title={title}>{title}</span>
                </span>
                <span className="recent-detail">
                  {topic && (
                    <span className="recent-topic" title={topic}>
                      {previousTurn && <span className="recent-previous">{t('recent.previousTurn', 'Previous')} · </span>}
                      <span>{topic}</span>
                    </span>
                  )}
                  <span className="recent-meta flex min-w-0 items-center gap-2 text-muted-foreground">
                    {showTurnState && (
                      <SessionTurnStatus sessionId={conversation.sessionId} running={isProcessing} attention={showAttentionIndicator} t={t} />
                    )}
                    {isProcessing && !showTurnState && (
                      <SessionProcessingIndicator label={t('tooltips.processingSessionIndicator', 'AI is responding')} />
                    )}
                    {hasBackgroundWork && (
                      <Tooltip content={t('tooltips.backgroundWorkIndicator', 'Background work running')} position="top">
                        <span
                          role="status"
                          aria-label={t('tooltips.backgroundWorkIndicator', 'Background work running')}
                          className="block size-2 shrink-0 rounded-full bg-purple-500 motion-safe:animate-pulse dark:bg-purple-400"
                        />
                      </Tooltip>
                    )}
                    {queued > 0 && (
                      <span className="shrink-0 font-medium text-primary">
                        {t('projectOverview.queued', { ns: 'common', count: queued, defaultValue: '{{count}} queued' })}
                      </span>
                    )}
                    <span className="recent-project flex min-w-0 items-center gap-1" title={conversation.projectDisplayName}>
                      <LLMProviderLogo provider={conversation.provider} agentId={conversation.agentId} className="size-3 shrink-0" />
                      <span className="truncate">{conversation.projectDisplayName}</span>
                    </span>
                    {age && (
                      <time className="ml-auto shrink-0 tabular-nums" dateTime={conversation.lastActivity ?? undefined}>
                        {age}
                      </time>
                    )}
                  </span>
                </span>
              </a>

              <SessionOptions
                className="recent-options absolute"
                sessionId={conversation.sessionId}
                sessionName={title}
                provider={conversation.provider}
                projectId={conversation.projectId}
                isProcessing={isProcessing}
                isEditing={sessionRename !== null}
                renameDraft={sessionRename?.draft ?? ''}
                onRenameDraftChange={sessionActions.onRenameDraftChange}
                onStartEditingSession={sessionActions.onStartEditingSession}
                onCancelEditingSession={sessionActions.onCancelEditingSession}
                onSaveEditingSession={sessionActions.onSaveEditingSession}
                onDeleteSession={sessionActions.onDeleteSession}
                // The fork path reads only the id, provider and owning project,
                // which is all a recents row knows about the session.
                onFork={sessionActions.onForkSession
                  ? () => sessionActions.onForkSession?.({
                    id: conversation.sessionId,
                    summary: conversation.sessionTitle,
                    __provider: conversation.provider,
                    __projectId: conversation.projectId ?? undefined,
                  })
                  : undefined}
                t={t}
              />
            </div>
          );
        })}
      </div>

      {hasMore && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-1 min-h-10 w-full text-xs text-muted-foreground"
          onClick={onLoadMore}
          disabled={isLoadingMore}
        >
          {isLoadingMore
            ? t('recent.loadingMore', 'Loading more...')
            : hasError ? t('recent.retryMore', 'Could not load more. Tap to retry')
              : t('recent.loadMore', 'Load older conversations')}
        </Button>
      )}
    </div>
  );
}
