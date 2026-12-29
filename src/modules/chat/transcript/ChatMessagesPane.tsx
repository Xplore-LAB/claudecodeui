import { useTranslation } from 'react-i18next';
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { Dispatch, ReactNode, RefObject, SetStateAction } from 'react';

import { mayContainBareDshView } from '@/modules/chat/utils/dshGoBareViews';
import { useTranscriptSessionId } from '@/modules/chat/context/TranscriptSessionContext';
import { useDshGoTurnNotes } from '@/modules/plugins';
import type { BackgroundTaskSummary,
  ChatMessage,
  SessionQuestionSummary,
  Project,
  ProjectSession,
  LLMProvider,
  ProviderModelActions,
  ProviderModelsDefinition } from '@/shared/types';
import { getIntrinsicMessageKey } from '@/modules/chat/utils/messageKeys';
import { groupConsecutiveTools, isToolGroupItem } from '@/modules/chat/utils/toolGrouping';
import { useLazyRowObserver } from '@/modules/chat/hooks/useLazyRowObserver';
import LazyMessageRow from '@/modules/chat/transcript/LazyMessageRow';
import { NativeDshTurnContext, type NativeDshTurn } from '@/modules/chat/context/IntelligentReplyDraftContext';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import ProviderSelectionEmptyState from '@/modules/chat/transcript/ProviderSelectionEmptyState';
import ToolGroupContainer from '@/modules/chat/transcript/ToolGroupContainer';
import LoadAllMessagesOverlay from '@/modules/chat/transcript/LoadAllMessagesOverlay';
import ChatExportMenu from '@/modules/chat/transcript/ChatExportMenu';
import { BackgroundTasksStrip } from '@/modules/chat/transcript/BackgroundTasksStrip';
import QuestionNavigation from '@/modules/chat/transcript/QuestionNavigation';

/**
 * How many of the newest rows mount with real content on the first commit,
 * before the lazy-row observer has had a chance to report what is actually
 * near the viewport. Covers a bit more than one screen of typical rows.
 */
const INITIAL_MOUNTED_TAIL_ROWS = 30;

type ChatMessagesPaneProps = {
  scrollContainerRef: RefObject<HTMLDivElement>;
  onWheel: () => void;
  onTouchMove: () => void;
  isLoadingSessionMessages: boolean;
  /** True while the viewed session has an active provider run in flight. */
  isProcessing?: boolean;
  /** Opens the terminal for sessions whose composer has no terminal shortcut. */
  onOpenTerminal?: () => void;
  nativePanelEntry?: ReactNode;
  chatMessages: ChatMessage[];
  selectedSession: ProjectSession | null;
  currentSessionId: string | null;
  provider: LLMProvider;
  agentLabel?: string;
  setProvider: (provider: LLMProvider) => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  providerModels: Record<LLMProvider, string>;
  setProviderModel: (provider: LLMProvider, model: string) => void;
  providerModelCatalog: Partial<Record<LLMProvider, ProviderModelsDefinition>>;
  providerModelActions: ProviderModelActions;
  providerModelsLoading: boolean;
  tasksEnabled: boolean;
  isTaskMasterInstalled: boolean | null;
  onShowAllTasks?: (() => void) | null;
  setInput: Dispatch<SetStateAction<string>>;
  isLoadingMoreMessages: boolean;
  hasMoreMessages: boolean;
  totalMessages: number;
  sessionMessagesCount: number;
  visibleMessageCount: number;
  visibleMessages: ChatMessage[];
  loadEarlierMessages: () => void;
  revealMessage: (message: ChatMessage) => void;
  onRevealQuestion?: (timestamp: string) => Promise<boolean>;
  showingQuestionContext?: boolean;
  indexedQuestions?: SessionQuestionSummary[];
  questionIndexStatus?: 'loading' | 'ready' | 'error';
  questionJumpStatus?: 'idle' | 'loading' | 'error';
  onReloadQuestionIndex?: () => void;
  onReturnToLatest?: () => void;
  /** The session's running background tasks from the activity map, for the strip to list ones whose rows are not loaded. */
  backgroundTasks?: BackgroundTaskSummary[];
  /** The chat websocket's send, which the background-tasks strip stops a task over. */
  sendMessage: (message: unknown) => void;
  loadAllMessages: () => void;
  allMessagesLoaded: boolean;
  isLoadingAllMessages: boolean;
  loadAllJustFinished: boolean;
  showLoadAllOverlay: boolean;
  createDiff: any;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  showRawParameters?: boolean;
  showThinking?: boolean;
  showToolActivity?: boolean;
  selectedProject: Project;
  /** Loads an already-sent message back into the composer; absent when the provider cannot re-run from a point. */
  onEditMessage?: (message: ChatMessage) => void;
  /** Branches the conversation into a new session ending at a message. */
  onForkFromMessage?: (message: ChatMessage) => void;
  /** Fetches the whole transcript for an export, which otherwise only sees the loaded page. */
  onLoadFullTranscript?: () => Promise<ChatMessage[]>;
};

/**
 * Keys for the rows inside a collapsed tool group. They only have to be unique
 * among that group's own rows (ToolGroupContainer disambiguates repeats), so
 * they do not depend on the pane's per-render key map — and being a module
 * function, the prop keeps its identity, which is what lets
 * memo(ToolGroupContainer) skip a group on a stream tick that did not touch it.
 */
const getGroupedMessageKey = (message: ChatMessage): string =>
  getIntrinsicMessageKey(message) ?? 'message-generated';

/**
 * Rendered by chat's ChatInterface as the scrolling transcript: the message
 * list and tool groups, the export menu, the provider empty state and the
 * load-all-history overlay.
 */
function ChatMessagesPane({
  scrollContainerRef,
  onWheel,
  onTouchMove,
  isLoadingSessionMessages,
  isProcessing = false,
  onOpenTerminal,
  nativePanelEntry,
  chatMessages,
  selectedSession,
  currentSessionId,
  provider,
  agentLabel,
  setProvider,
  textareaRef,
  providerModels,
  setProviderModel,
  providerModelCatalog,
  providerModelActions,
  providerModelsLoading,
  tasksEnabled,
  isTaskMasterInstalled,
  onShowAllTasks,
  setInput,
  isLoadingMoreMessages,
  hasMoreMessages,
  totalMessages,
  sessionMessagesCount,
  visibleMessageCount,
  visibleMessages,
  loadEarlierMessages,
  revealMessage,
  onRevealQuestion,
  showingQuestionContext = false,
  indexedQuestions,
  questionIndexStatus,
  questionJumpStatus,
  onReloadQuestionIndex,
  onReturnToLatest,
  backgroundTasks,
  sendMessage,
  loadAllMessages,
  allMessagesLoaded,
  isLoadingAllMessages,
  loadAllJustFinished,
  showLoadAllOverlay,
  createDiff,
  onEditMessage,
  onForkFromMessage,
  onLoadFullTranscript,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  showToolActivity = true,
  selectedProject,
}: ChatMessagesPaneProps) {
  const { t } = useTranslation('chat');
  const transcriptId = useTranscriptSessionId();
  const notesForTurn = useDshGoTurnNotes(hasMoreMessages ? null : currentSessionId || transcriptId);
  const turnEndRows = useMemo(() => {
    const rows = new Map<ChatMessage, number>();
    if (hasMoreMessages) return rows;
    let turn = 0;
    let lastReply: ChatMessage | undefined;
    for (const message of chatMessages) {
      if (message.type === 'user') {
        if (lastReply) rows.set(lastReply, turn);
        turn += 1;
        lastReply = undefined;
      } else if (turn > 0 && message.type === 'assistant' && !message.isToolUse &&
          !message.isThinking && message.content?.trim()) {
        lastReply = message;
      }
    }
    if (lastReply && !isProcessing) rows.set(lastReply, turn);
    return rows;
  }, [chatMessages, hasMoreMessages, isProcessing]);
  const lazyRows = useLazyRowObserver(scrollContainerRef);
  const sessionKey = selectedSession?.id || currentSessionId || transcriptId;
  const revealed = useRef<string | null>(null);
  const ready = !isLoadingSessionMessages && chatMessages.length > 0;
  // Move the viewport once, never individual messages or a streaming transcript.
  useLayoutEffect(() => {
    const view = scrollContainerRef.current;
    if (!view || !sessionKey || !ready || revealed.current === sessionKey) return;
    revealed.current = sessionKey;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const transition = view.animate?.([
      { opacity: 0.64, transform: 'translateY(4px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 155, easing: 'cubic-bezier(.2,.7,.25,1)' });
    return () => transition?.cancel();
  }, [ready, sessionKey, scrollContainerRef]);
  const transcriptProvider = selectedSession?.__provider ?? selectedSession?.provider ?? provider;
  // ACP plans are user-facing progress, so they stay visible with tool details hidden.
  const renderedMessages = useMemo(
    () => visibleMessages.filter((message) => message.type !== 'acp-turn-status'
      && (showToolActivity || !message.isToolUse || (transcriptProvider === 'acp' && message.toolName === 'TodoWrite'))),
    [showToolActivity, transcriptProvider, visibleMessages],
  );
  const groupedVisibleMessages = useMemo(
    () => groupConsecutiveTools(renderedMessages, Boolean(showThinking)),
    [renderedMessages, showThinking],
  );

  // Stable, deterministic keys for the messages rendered this pass.
  //
  // A server refresh can replace source records with equivalent new objects, so
  // object identity is not a durable React key across pagination or hydration.
  // Deriving keys from this render's ordered messages (intrinsic key,
  // disambiguated by occurrence index on collision) preserves existing DOM
  // nodes and component state when older history is prepended.
  const messageKeyMap = useMemo(() => {
    const keys = new WeakMap<ChatMessage, string>();
    const occurrences = new Map<string, number>();
    const assign = (message: ChatMessage) => {
      const intrinsicKey = getIntrinsicMessageKey(message) ?? 'message-generated';
      const seen = occurrences.get(intrinsicKey) ?? 0;
      occurrences.set(intrinsicKey, seen + 1);
      keys.set(message, seen === 0 ? intrinsicKey : `${intrinsicKey}__${seen}`);
    };
    for (const item of groupedVisibleMessages) {
      if (isToolGroupItem(item)) {
        item.messages.forEach(assign);
      } else {
        assign(item);
      }
    }
    return keys;
  }, [groupedVisibleMessages]);

  const getMessageKey = useCallback(
    (message: ChatMessage) =>
      messageKeyMap.get(message) ?? getIntrinsicMessageKey(message) ?? 'message-generated',
    [messageKeyMap],
  );

  return (
    <>
      {(onOpenTerminal || nativePanelEntry || chatMessages.length > 0) && (
        <div data-export-only={!onOpenTerminal && !nativePanelEntry ? 'true' : undefined}
          className="chat-transcript-tools relative z-10 mx-auto flex w-full max-w-[var(--chat-column,54.25rem)] shrink-0 items-start justify-between gap-2 px-4 py-1">
          <div className="max-h-24 min-w-0 overflow-y-auto">
            <BackgroundTasksStrip
              messages={chatMessages}
              tasks={backgroundTasks}
              sessionId={selectedSession?.id || currentSessionId}
              sendMessage={sendMessage}
              onReveal={revealMessage}
              onLoadAll={loadAllMessages}
            />
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {nativePanelEntry}
            {onOpenTerminal && (
              <button type="button" onClick={onOpenTerminal}
                className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
                {t('openTerminal')}
              </button>
            )}
            {chatMessages.length > 0 && (
              <ChatExportMenu
                key={selectedSession?.id || currentSessionId}
                messages={chatMessages}
                sessionTitle={selectedSession?.summary || selectedSession?.title}
                provider={provider}
                selectedProject={selectedProject}
                createDiff={createDiff}
                onLoadFullTranscript={selectedSession?.id || currentSessionId ? onLoadFullTranscript : undefined}
              />
            )}
          </div>
        </div>
      )}
      <div className="chat-transcript-layout relative flex min-h-0 min-w-0 flex-1">
      <div
        ref={scrollContainerRef}
        onWheel={onWheel}
        onTouchMove={onTouchMove}
        className="chat-messages-pane relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden py-3 pr-5 sm:py-4 sm:pr-8"
      >
      <div className="mx-auto w-full max-w-[var(--chat-column,54.25rem)] space-y-3 px-3 sm:space-y-4 sm:px-4">
      {(isLoadingSessionMessages || isProcessing) && chatMessages.length === 0 ? (
        <div className="mt-8 text-center text-gray-500 dark:text-gray-400">
          <div className="flex items-center justify-center space-x-2">
            <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
            <p>{t('session.loading.sessionMessages')}</p>
          </div>
        </div>
      ) : chatMessages.length === 0 && provider === 'acp' ? (
        <p className="mx-auto mt-12 text-center text-sm text-muted-foreground">{t('input.startAgentConversation', { agent: agentLabel ?? 'Agent' })}</p>
      ) : chatMessages.length === 0 ? (
        <ProviderSelectionEmptyState
          selectedSession={selectedSession}
          currentSessionId={currentSessionId}
          provider={provider}
          setProvider={setProvider}
          textareaRef={textareaRef}
          providerModels={providerModels}
          setProviderModel={setProviderModel}
          providerModelCatalog={providerModelCatalog}
          providerModelActions={providerModelActions}
          providerModelsLoading={providerModelsLoading}
          tasksEnabled={tasksEnabled}
          isTaskMasterInstalled={isTaskMasterInstalled}
          onShowAllTasks={onShowAllTasks}
          setInput={setInput}
        />
      ) : (
        <>
          {/* Loading indicator for older messages (hide when load-all is active) */}
          {showingQuestionContext && (
            <div className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-md border bg-background px-3 py-1.5 text-xs text-muted-foreground">
              <span>{t('questionNavigation.context', 'Earlier messages')}</span>
              <button type="button" onClick={onReturnToLatest} className="rounded px-2 py-1 text-primary hover:bg-accent">
                {t('questionNavigation.latest', 'Back to latest')}
              </button>
            </div>
          )}
          {!showingQuestionContext && isLoadingMoreMessages && !isLoadingAllMessages && !allMessagesLoaded && (
            <div className="py-3 text-center text-gray-500 dark:text-gray-400">
              <div className="flex items-center justify-center space-x-2">
                <div className="h-4 w-4 animate-spin rounded-full border-b-2 border-gray-400" />
                <p className="text-sm">{t('session.loading.olderMessages')}</p>
              </div>
            </div>
          )}

          {/* Indicator showing there are more messages to load (hide when all loaded) */}
          {!showingQuestionContext && hasMoreMessages && !isLoadingMoreMessages && !allMessagesLoaded && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {totalMessages > 0 && (
                <span>
                  {t('session.messages.showingOf', { shown: sessionMessagesCount, total: totalMessages })}{' '}
                  <span className="text-xs">{t('session.messages.scrollToLoad')}</span>
                </span>
              )}
            </div>
          )}

          {!showingQuestionContext && <LoadAllMessagesOverlay
            showLoadAllOverlay={showLoadAllOverlay}
            isLoadingAllMessages={isLoadingAllMessages}
            loadAllJustFinished={loadAllJustFinished}
            totalMessages={totalMessages}
            onLoadAllMessages={loadAllMessages}
          />}

          {/* Legacy message count indicator (for non-paginated view) */}
          {!showingQuestionContext && !hasMoreMessages && chatMessages.length > visibleMessageCount && (
            <div className="border-b border-gray-200 py-2 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
              {t('session.messages.showingLast', { count: visibleMessageCount, total: chatMessages.length })} |
              <button className="ml-1 text-blue-600 underline hover:text-blue-700" onClick={loadEarlierMessages}>
                {t('session.messages.loadEarlier')}
              </button>
              {!allMessagesLoaded && <>{' | '}<button
                className="text-blue-600 underline hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300"
                onClick={loadAllMessages}
              >
                {t('session.messages.loadAll')}
              </button></>}
            </div>
          )}

          {(() => {
            let prevMessage: ChatMessage | null = null;
            const rowCount = groupedVisibleMessages.length;
            const cardTurns = new Map<ChatMessage, NativeDshTurn>();
            let nextUser: string | undefined;
            let laterAssistant = false;
            const turnMessages = showingQuestionContext ? visibleMessages : chatMessages;
            for (let index = turnMessages.length - 1; index >= 0; index--) {
              const message = turnMessages[index];
              if (message.type === 'user') {
                nextUser = message.content ?? '';
                laterAssistant = false;
              } else if (message.type === 'assistant' && !message.isToolUse && !message.isThinking && message.content?.trim()) {
                if (message.content.includes('dsh-ui') || mayContainBareDshView(message.content)) cardTurns.set(message, {
                  active: !showingQuestionContext && nextUser === undefined && !laterAssistant && !isProcessing,
                  running: !showingQuestionContext && nextUser === undefined && !laterAssistant && isProcessing,
                  response: nextUser?.trimStart().startsWith('[dsh-ui reply]') ? nextUser : undefined,
                  sessionId: currentSessionId || transcriptId || undefined,
                  messageId: getMessageKey(message),
                });
                laterAssistant = true;
              }
            }

            return groupedVisibleMessages.map((item, index) => {
              // Rows near the tail mount their content on first commit so the
              // initial scroll-to-bottom measures real heights; older rows
              // start as placeholders and mount when scrolled toward.
              const initiallyNearViewport = index >= rowCount - INITIAL_MOUNTED_TAIL_ROWS;

              if (isToolGroupItem(item)) {
                const groupPrevMessage = prevMessage;
                prevMessage = item.messages[item.messages.length - 1] || prevMessage;

                return (
                  <LazyMessageRow
                    key={`tool-group-${getMessageKey(item.messages[0])}`}
                    lazyRows={lazyRows}
                    timestamp={item.timestamp}
                    initiallyNearViewport={initiallyNearViewport}
                  >
                    <ToolGroupContainer
                      group={item}
                      prevMessage={groupPrevMessage}
                      createDiff={createDiff}
                      getMessageKey={getGroupedMessageKey}
                      onFileOpen={onFileOpen}
                      onShowSettings={onShowSettings}
                      onGrantToolPermission={onGrantToolPermission}
                      showRawParameters={showRawParameters}
                      showThinking={showThinking}
                      selectedProject={selectedProject}
                      provider={transcriptProvider}
                      agentId={selectedSession?.agentId}
                      agentLabel={agentLabel}
                    />
                  </LazyMessageRow>
                );
              }

              const messagePrevMessage = prevMessage;
              prevMessage = item;
              const turn = turnEndRows.get(item);
              const turnNotes = turn ? notesForTurn(turn) : [];

              return (
                <LazyMessageRow
                  key={getMessageKey(item)}
                  lazyRows={lazyRows}
                  timestamp={item.timestamp}
                  isUserMessage={item.type === 'user'}
                  initiallyNearViewport={initiallyNearViewport}
                >
                  <NativeDshTurnContext.Provider value={cardTurns.get(item) ?? null}>
                  <MessageComponent
                    message={item}
                    prevMessage={messagePrevMessage}
                    createDiff={createDiff}
                    onFileOpen={onFileOpen}
                    onShowSettings={onShowSettings}
                    onGrantToolPermission={onGrantToolPermission}
                    showRawParameters={showRawParameters}
                    showThinking={showThinking}
                    selectedProject={selectedProject}
                    provider={transcriptProvider}
                    agentId={selectedSession?.agentId}
                    agentLabel={agentLabel}
                    onEditMessage={onEditMessage}
                    onForkFromMessage={onForkFromMessage}
                  />
                  </NativeDshTurnContext.Provider>
                  {turnNotes.length > 0 && <div className="flex flex-wrap gap-x-2 px-3 pb-2 text-xs text-muted-foreground">
                    {turnNotes.map((note, index) => <span key={index} data-tone={note.tone}
                      className="data-[tone=bad]:text-destructive data-[tone=good]:text-emerald-700 dark:data-[tone=good]:text-emerald-400 data-[tone=warn]:text-amber-700 dark:data-[tone=warn]:text-amber-400">
                      {note.text}
                    </span>)}
                  </div>}
                </LazyMessageRow>
              );
            });
          })()}
        </>
      )}
      </div>
      </div>
        {onRevealQuestion && <QuestionNavigation
          key={selectedSession?.id || currentSessionId || transcriptId}
          messages={chatMessages}
          scrollContainerRef={scrollContainerRef}
          hasOlderMessages={hasMoreMessages}
          indexedQuestions={indexedQuestions}
          indexStatus={questionIndexStatus}
          jumpStatus={questionJumpStatus}
          onReloadIndex={onReloadQuestionIndex}
          onReveal={onRevealQuestion}
        />}
      </div>
    </>
  );
}

export default memo(ChatMessagesPane);
