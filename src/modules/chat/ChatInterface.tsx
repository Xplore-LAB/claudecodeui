import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDownIcon } from 'lucide-react';

import { DshGoComposerActions, DshGoComposerStrip, DshGoPlacementActions } from '@/modules/plugins';
import { useTasksSettings } from '@/modules/task-master';
import { usePaletteOpsRegister } from '@/modules/command-palette';
import { WorkspacePdfPreviewProvider } from '@/modules/paper-library';
import { draftSaveFailed, retryDraftSave, subscribeToChatDrafts } from '@/shared/chatDrafts';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import PermissionContext from '@/modules/chat/context/PermissionContext';
import CodexAccountSwitch from '@/modules/chat/composer/CodexAccountSwitch';
import AcpReplyStatus from '@/modules/chat/composer/AcpReplyStatus';
import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { TranscriptSessionContext } from '@/modules/chat/context/TranscriptSessionContext';
import { api, uploadChatAttachments } from '@/shared/api';
import { prepareChatDraft } from '@/shared/utils';
import { shouldRequestVisualReply } from '@/shared/uiPreferences';
import type {
  ChatMessage,
  PaperEvidence,
  Project,
  ProjectSession,
  SessionEstablishedContext,
  SessionNavigationOptions,
  TerminalMessageUpdate,
} from '@/shared/types';
import { useChatProviderState } from '@/modules/chat/hooks/useChatProviderState';
import { useScheduledMessages } from '@/modules/chat/composer/useScheduledMessages';
import { useChatSessionState } from '@/modules/chat/hooks/useChatSessionState';
import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { useSessionStore } from '@/modules/chat/hooks/useSessionStore';
import {
  useProcessingSessions,
  useSessionProtectionActions,
} from '@/shared/context/SessionProtectionContext';
import ChatMessagesPane from '@/modules/chat/transcript/ChatMessagesPane';
import { IntelligentReplyDraftContext, NativeDshSendContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import TranscriptQuoteButton from '@/modules/chat/transcript/TranscriptQuoteButton';
import ChatComposer from '@/modules/chat/composer/ChatComposer';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import { useTerminalChatComposer } from '@/modules/chat/hooks/useTerminalChatComposer';
import CommandResultModal from '@/modules/chat/modals/CommandResultModal';

type ChatInterfaceProps = {
  isActive: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  onFileOpen?: (filePath: string, diffInfo?: any) => void;
  onOpenPaperLibrary?: (id: string, anchor: PaperEvidence) => void;
  onNavigateToSession?: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished?: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings?: () => void;
  /** Opens the shared agent terminal from the workspace chat view. */
  onOpenTerminal?: () => void;
  agentLabel?: string;
  /** Route the composer to the shared terminal, including existing Codex threads that resume on send. */
  terminalOwned?: boolean;
  onTerminalReconnect?: () => void;
  /** Keep the editor visible while its native process starts, with sends disabled until ownership is confirmed. */
  terminalStarting?: boolean;
  /** Lets the paper library append to the mounted composer only while the same draft is editable. */
  paperDraftRef?: React.Ref<(scope: string, text: string) => boolean>;
  researchDraft?: string;
  onResearchDraftInserted?: () => void;
  showRawParameters?: boolean;
  showThinking?: boolean;
  showToolActivity?: boolean;
  sendByCtrlEnter?: boolean;
  externalMessageUpdate?: number;
  newSessionTrigger?: number;
  onTaskClick?: (...args: unknown[]) => void;
  onShowAllTasks?: (() => void) | null;
};

/**
 * Used by the project-workspace module (via the chat barrel) to render a
 * project session's chat tab; it owns the session, provider, realtime and
 * composer state that ChatMessagesPane and ChatComposer render.
 */
function ChatInterface({
  isActive,
  selectedProject,
  selectedSession,
  ws,
  sendMessage,
  onFileOpen,
  onOpenPaperLibrary,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  onOpenTerminal,
  agentLabel,
  terminalOwned = false,
  onTerminalReconnect,
  terminalStarting = false,
  paperDraftRef,
  researchDraft,
  onResearchDraftInserted,
  showRawParameters,
  showThinking,
  showToolActivity = true,
  sendByCtrlEnter,
  externalMessageUpdate,
  newSessionTrigger,
  onShowAllTasks,
}: ChatInterfaceProps) {
  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const { subscribe } = useWebSocket();
  const { t, i18n } = useTranslation('chat');
  const visualLocale = i18n?.resolvedLanguage ?? i18n?.language;
  const processingSessions = useProcessingSessions();
  const {
    markSessionProcessing: onSessionProcessing,
    markSessionIdle: onSessionIdle,
    markSessionBackground: onSessionBackground,
    getSessionActivity,
  } = useSessionProtectionActions();

  const sessionStore = useSessionStore();
  // When each session's `chat.subscribe` was last sent; idle acks older than
  // a later local request are discarded as stale.
  const statusCheckSentAtRef = useRef(new Map<string, number>());
  // Highest live `seq` observed per session. Written by the realtime handler
  // on every sequenced frame, read whenever a `chat.subscribe` is sent so the
  // server replays only the events this client actually missed.
  const lastSeqRef = useRef(new Map<string, number>());

  const {
    provider,
    setProvider,
    providerModels,
    setStoredProviderModel,
    currentProviderEffort,
    currentProviderEffortOptions,
    currentProviderModel,
    currentProviderModelOptions,
    permissionMode,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    availablePermissionModes,
    selectPermissionMode,
    cyclePermissionMode,
    providerModelCatalog,
    providerModelsLoading,
    providerModelActions,
    selectProviderModel,
    selectProviderEffort,
    resolvePermissionModeForProvider,
    supportsMessageEditing,
    supportsSessionForking,
  } = useChatProviderState({
    selectedSession,
    selectedProject,
  });

  const {
    chatMessages,
    addMessage,
    sessionActivity,
    isProcessing,
    canAbortSession,
    currentSessionId,
    setCurrentSessionId,
    isLoadingSessionMessages,
    isLoadingMoreMessages,
    hasMoreMessages,
    totalMessages,
    isUserScrolledUp,
    readingHistory,
    setIsUserScrolledUp,
    tokenBudget,
    setTokenBudget,
    visibleMessageCount,
    visibleMessages,
    loadEarlierMessages,
    revealMessage,
    revealQuestion,
    showingQuestionContext,
    questionIndex,
    loadQuestionIndex,
    questionJumpStatus,
    loadAllMessages,
    loadFullTranscript,
    allMessagesLoaded,
    isLoadingAllMessages,
    loadAllJustFinished,
    showLoadAllOverlay,
    createDiff,
    scrollContainerRef,
    scrollToBottom,
    scrollToBottomAndReset,
    handleScroll,
    requestLatestMessages,
  } = useChatSessionState({
    isActive,
    selectedProject,
    selectedSession,
    ws,
    sendMessage,
    externalMessageUpdate,
    newSessionTrigger,
    processingSessions,
    onSessionIdle,
    statusCheckSentAtRef,
    lastSeqRef,
    sessionStore,
  });

  // Brand-new conversation: the composer allocated a stable session id via
  // the session gateway before the first send. Record it locally and put it
  // in the URL — this id never changes again, so there is no later handoff.
  const handleSessionEstablished = useCallback<NonNullable<ChatInterfaceProps['onSessionEstablished']>>((sessionId, context) => {
    setCurrentSessionId(sessionId);
    onSessionEstablished?.(sessionId, context);
    onNavigateToSession?.(sessionId);
  }, [setCurrentSessionId, onSessionEstablished, onNavigateToSession]);

  const handleTerminalMessageState = useCallback((update: TerminalMessageUpdate) => {
    const id = `local_terminal_${update.requestId}`;
    if (update.state === 'failed') {
      sessionStore.updateLocalMessage(update.sessionId, id, null);
      return;
    }
    const row = {
      id, sessionId: update.sessionId, provider,
      kind: 'text' as const, role: 'user' as const, content: update.content,
      images: update.images, files: update.files,
      timestamp: new Date(update.timestamp).toISOString(), deliveryState: update.state,
      ...(update.state === 'delivered' ? { terminalSubmittedAt: update.timestamp } : {}),
    };
    if (update.state === 'sending') {
      if (sessionStore.getSessionSlot(update.sessionId)?.realtimeMessages.some((message) => message.id === id)) {
        sessionStore.updateLocalMessage(update.sessionId, id, row);
      } else sessionStore.appendRealtime(update.sessionId, row);
      scrollToBottomAndReset();
    } else sessionStore.updateLocalMessage(update.sessionId, id, row);
  }, [provider, scrollToBottomAndReset, sessionStore]);
  const terminalComposer = useTerminalChatComposer({
    sessionId: selectedSession?.id ?? null, enabled: terminalOwned && Boolean(selectedSession) && !terminalStarting,
    isActive, provider, tokenBudget, workspaceLabel: selectedProject?.displayName,
    onMessageState: handleTerminalMessageState, onOpenTerminal,
    onSent: () => { if (selectedSession) void requestLatestMessages(selectedSession.id); },
  });

  const {
    input,
    setInput,
    draftScope,
    replaceDraftInScope,
    textareaRef,
    inputHighlightRef,
    slashCommandsCount,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    showFileDropdown,
    filteredFiles,
    selectedFileIndex,
    renderInputWithMentions,
    selectFile,
    attachedFiles,
    setAttachedFiles,
    fileErrors,
    getRootProps,
    getInputProps,
    isDragActive,
    openAttachmentPicker,
    handleSubmit,
    sendNativeDshReply,
    runReadOnlyChatCommand,
    queuedDraft,
    editQueuedDraft,
    deleteQueuedDraft,
    handleVoiceTranscript,
    handleInputChange,
    handleKeyDown,
    handlePaste,
    handleTextareaClick,
    handleTextareaInput,
    syncInputOverlayScroll,
    handleClearInput,
    handleAbortSession,
    handlePermissionDecision,
    handleGrantToolPermission,
    commandModalPayload,
    closeCommandModal,
    showCostModal,
    editingAnchorId,
    beginEditMessage,
    cancelEditMessage,
  } = useChatComposerState({
    submitToTerminal: terminalOwned ? terminalComposer.submit : undefined,
    onTerminalCommand: terminalOwned ? terminalComposer.handleCommand : undefined,
    selectedProject,
    selectedSession,
    currentSessionId,
    provider,
    permissionMode,
    cyclePermissionMode,
    currentProviderModel,
    currentProviderEffort,
    isLoading: isProcessing,
    processingSessions,
    canAbortSession,
    tokenBudget,
    sendMessage,
    sendByCtrlEnter,
    onSessionProcessing,
    onSessionEstablished: handleSessionEstablished,
    onFileOpen,
    onShowSettings,
    scrollToBottom,
    addMessage,
    setIsUserScrolledUp,
    setPendingPermissionRequests,
    resolvePermissionModeForProvider,
  });

  // On WebSocket reconnect, request a bounded persisted-tail sync (deferred
  // while Chat is hidden), then re-subscribe — the
  // `chat_subscribed` ack restores or clears the activity indicator, replays
  // missed live events, and re-attaches a still-running stream to this socket.
  const handleWebSocketReconnect = useCallback(async () => {
    if (!selectedProject || !selectedSession) return;
    await requestLatestMessages(selectedSession.id, isActive);
    statusCheckSentAtRef.current.set(selectedSession.id, Date.now());
    sendMessage({
      type: 'chat.subscribe',
      sessions: [{
        sessionId: selectedSession.id,
        lastSeq: lastSeqRef.current.get(selectedSession.id) ?? 0,
      }],
    });
  }, [isActive, requestLatestMessages, selectedProject, selectedSession, sendMessage]);

  useChatRealtimeHandlers({
    isActive,
    subscribe,
    provider,
    selectedSession,
    currentSessionId,
    setTokenBudget,
    pendingPermissionRequests,
    setPendingPermissionRequests,
    lastSeqRef,
    statusCheckSentAtRef,
    onSessionProcessing,
    onSessionIdle,
    onSessionBackground,
    getSessionActivity,
    onWebSocketReconnect: handleWebSocketReconnect,
    requestLatestMessages,
    sessionStore,
  });

  // Lets other modules (the quick settings Commands tab) hand text to the
  // composer: append it after a separator, then focus the textarea with
  // the caret at the end once React has rendered the new value.
  const insertComposerText = useCallback((text: string, separator = ' ') => {
    if (!textareaRef.current) return false;
    setInput((previous) => {
      const gap = previous && (separator !== ' ' || !/\s$/.test(previous)) ? separator : '';
      return `${previous}${gap}${text}`;
    });
    window.requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) {
        return;
      }
      textarea.focus();
      const caretPosition = textarea.value.length;
      textarea.setSelectionRange(caretPosition, caretPosition);
    });
    return true;
  }, [setInput, textareaRef]);

  const appendFormDraft = useCallback((response: string) => insertComposerText(response, '\n\n'), [insertComposerText]);

  const insertedResearchDraft = useRef<string | undefined>(undefined);
  usePaletteOpsRegister({ insertComposerText, runReadOnlyChatCommand });

  useEffect(() => {
    if (isActive && !currentSessionId && researchDraft && insertedResearchDraft.current !== researchDraft
      && insertComposerText(researchDraft, '\n\n')) {
      insertedResearchDraft.current = researchDraft;
      onResearchDraftInserted?.();
    }
    if (!researchDraft) insertedResearchDraft.current = undefined;
  }, [isActive, currentSessionId, researchDraft, insertComposerText, onResearchDraftInserted]);

  useEffect(() => {
    if (!isActive || !canAbortSession) return;

    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.isComposing) return;
      // Escape belongs to the foreground layer before it can interrupt a running turn.
      if (document.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-escape-layer], .workspace-touch-sidebar.visible, details[open] > summary[aria-label], [aria-expanded="true"][aria-haspopup]')) return;
      event.preventDefault();
      handleAbortSession();
    };

    window.addEventListener('keydown', handleGlobalEscape);
    return () => window.removeEventListener('keydown', handleGlobalEscape);
  }, [isActive, canAbortSession, handleAbortSession]);

  /**
   * Branches the conversation into a new session that ends at this message,
   * then opens it. The session being viewed is left exactly as it was.
   */
  const handleForkFromMessage = useCallback(async (message: ChatMessage) => {
    const anchorId = message.transcriptAnchorId;
    const sourceSessionId = selectedSession?.id;
    if (!anchorId || !sourceSessionId) return;

    try {
      const response = await api.forkSession(sourceSessionId, { upToAnchorId: anchorId });
      const payload = await response.json();
      const forkedSessionId = payload?.data?.sessionId;
      if (!response.ok || typeof forkedSessionId !== 'string') {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      onNavigateToSession?.(forkedSessionId);
    } catch (error) {
      console.error('Error forking session:', error);
    }
  }, [onNavigateToSession, selectedSession?.id]);

  const { scheduledMessages, schedule: scheduleMessage, cancel: cancelScheduledMessage } =
    useScheduledMessages(currentSessionId || selectedSession?.id || null);

  /**
   * Hands the composer's current text to the server to send later, and clears
   * the box as a send would — the message has left the composer either way.
   */
  const handleScheduleMessage = useCallback(async (scheduledFor: Date) => {
    if (!input.trim()) return;
    const draft = prepareChatDraft(input, t('input.textAttachmentMessage'));
    if (!draft) {
      addMessage({ type: 'error', content: t('input.textAttachmentTooLarge'), timestamp: new Date() });
      return;
    }
    let attachments;
    if (draft.attachment) {
      try {
        attachments = await uploadChatAttachments([draft.attachment]);
      } catch {
        addMessage({ type: 'error', content: t('input.textAttachmentUploadFailed'), timestamp: new Date() });
        return;
      }
    }

    const scheduled = await scheduleMessage({
      content: draft.message.trim(),
      scheduledFor,
      options: { model: currentProviderModel, effort: currentProviderEffort, permissionMode,
        intelligentUi: shouldRequestVisualReply(draft.message), visualLocale, ...(attachments ? { attachments } : {}) },
    });
    if (scheduled && draftScope) replaceDraftInScope(draftScope, input, '');
  }, [addMessage, currentProviderEffort, currentProviderModel, draftScope, input, permissionMode, replaceDraftInScope, scheduleMessage, t, visualLocale]);

  const permissionContextValue = useMemo(() => ({
    pendingPermissionRequests,
    handlePermissionDecision,
  }), [pendingPermissionRequests, handlePermissionDecision]);

  // Lets markdown image paths in the transcript resolve against this project.
  const markdownWorkspaceValue = useMemo(() => ({
    projectId: selectedProject?.projectId ?? null,
  }), [selectedProject?.projectId]);

  // Lets a workflow card fetch its agents' timelines for this session.
  const transcriptSessionValue = useMemo(() => ({ sessionId: currentSessionId }), [currentSessionId]);

  // A composer pick becomes the default for new chats and, when a session is
  // open, is recorded against that session so reopening it restores this model.
  const handleSelectComposerModel = useCallback(async (model: string) => {
    try {
      await selectProviderModel(provider, model, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session model:', error);
    }
  }, [currentSessionId, provider, selectProviderModel, selectedSession?.id]);

  const handleSelectComposerEffort = useCallback(async (effort: string) => {
    try {
      await selectProviderEffort(provider, effort, currentSessionId || selectedSession?.id || null);
    } catch (error) {
      console.error('Error changing the active session reasoning effort:', error);
    }
  }, [currentSessionId, provider, selectProviderEffort, selectedSession?.id]);

  // Subscribe only to the selected draft's save failure, independent of message delivery.
  const saveFailed = useSyncExternalStore(subscribeToChatDrafts,
    () => Boolean(draftScope && draftSaveFailed(draftScope)), () => false);

  useImperativeHandle(paperDraftRef, () => (scope, text) => {
    const field = textareaRef.current;
    if (!field || field.disabled || field.value !== input || !text.trim() || draftScope !== scope ||
      editingAnchorId || queuedDraft || saveFailed || terminalStarting || terminalComposer.accountSwitching ||
      terminalComposer.composerProps.submissionPending) return false;
    if (!replaceDraftInScope(scope, input, input ? input + '\n\n' + text : text)) return false;
    requestAnimationFrame(() => {
      if (textareaRef.current !== field || !field.isConnected || !field.getClientRects().length) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    });
    return true;
  });

  const selectedProviderLabel =
    provider === 'acp' ? agentLabel ?? 'Agent' : provider === 'cursor'
      ? t('messageTypes.cursor')
      : provider === 'codex'
        ? t('messageTypes.codex')
        : provider === 'opencode'
            ? t('messageTypes.opencode', { defaultValue: 'OpenCode' })
          : t('messageTypes.claude');

  if (!selectedProject) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-center text-muted-foreground">
          <p className="text-sm">
            {t('projectSelection.startChatWithProvider', {
              provider: selectedProviderLabel,
              defaultValue: 'Select a project to start chatting with {{provider}}',
            })}
          </p>
        </div>
      </div>
    );
  }


  function replaceComposerDraft(expected: string, text: string): boolean {
    const textarea = textareaRef.current;
    if (!draftScope || !textarea || textarea.value !== expected
      || !replaceDraftInScope(draftScope, expected, text)) return false;
    textarea.focus({ preventScroll: true });
    return true;
  }

  const appendTranscriptDraft = isActive && !editingAnchorId && !terminalComposer.composerProps.submissionPending
    ? appendFormDraft : null;

  return (
    <PermissionContext.Provider value={permissionContextValue}>
      <div className="chat-session-layout flex h-full min-h-0 flex-col">
        <MarkdownWorkspaceContext.Provider value={markdownWorkspaceValue}>
          <TranscriptSessionContext.Provider value={transcriptSessionValue}>
            <IntelligentReplyDraftContext.Provider value={appendTranscriptDraft}>
              <NativeDshSendContext.Provider value={
                isActive && !editingAnchorId && (terminalOwned
                  ? !terminalStarting && !terminalComposer.composerProps.submissionPending
                  : ws?.readyState === WebSocket.OPEN) ? sendNativeDshReply : null
              }>
              <WorkspacePdfPreviewProvider
                scopeKey={JSON.stringify([selectedProject.projectId, selectedSession?.id ?? currentSessionId, isActive])}
                appendDraft={appendTranscriptDraft ?? undefined}
                onOpenLibrary={onOpenPaperLibrary}
              >
              <ChatMessagesPane
                scrollContainerRef={scrollContainerRef}
                // Not redundant with the `scroll` listener. A first page is 20 rows,
                // tool results fold into their calls, and the "load earlier" link is
                // hidden while more pages exist — so a short transcript is often not
                // scrollable at all and never emits `scroll`. Wheel and touch are
                // then the only way to reach the top pager or the "load all" overlay.
                onWheel={handleScroll}
                onTouchMove={handleScroll}
                isLoadingSessionMessages={isLoadingSessionMessages}
                isProcessing={isProcessing}
                onOpenTerminal={terminalOwned ? undefined : onOpenTerminal}
                nativePanelEntry={undefined}
                chatMessages={chatMessages}
                selectedSession={selectedSession}
                currentSessionId={currentSessionId}
                provider={provider}
                agentLabel={agentLabel}
                setProvider={setProvider}
                textareaRef={textareaRef}
                providerModels={providerModels}
                setProviderModel={setStoredProviderModel}
                providerModelCatalog={providerModelCatalog}
                providerModelActions={providerModelActions}
                providerModelsLoading={providerModelsLoading}
                tasksEnabled={tasksEnabled}
                isTaskMasterInstalled={isTaskMasterInstalled}
                onShowAllTasks={onShowAllTasks}
                setInput={setInput}
                isLoadingMoreMessages={isLoadingMoreMessages}
                hasMoreMessages={hasMoreMessages}
                totalMessages={totalMessages}
                sessionMessagesCount={chatMessages.length}
                visibleMessageCount={visibleMessageCount}
                visibleMessages={visibleMessages}
                loadEarlierMessages={loadEarlierMessages}
                revealMessage={revealMessage}
                onRevealQuestion={revealQuestion}
                showingQuestionContext={showingQuestionContext}
                indexedQuestions={questionIndex?.items}
                questionIndexStatus={questionIndex?.status}
                questionJumpStatus={questionJumpStatus}
                onReloadQuestionIndex={loadQuestionIndex}
                onReturnToLatest={scrollToBottomAndReset}
                backgroundTasks={sessionActivity?.tasks}
                sendMessage={sendMessage}
                loadAllMessages={loadAllMessages}
                allMessagesLoaded={allMessagesLoaded}
                isLoadingAllMessages={isLoadingAllMessages}
                loadAllJustFinished={loadAllJustFinished}
                showLoadAllOverlay={showLoadAllOverlay}
                createDiff={createDiff}
                onFileOpen={onFileOpen}
                onShowSettings={onShowSettings}
                onGrantToolPermission={handleGrantToolPermission}
                showRawParameters={showRawParameters}
                showThinking={showThinking}
                showToolActivity={showToolActivity}
                selectedProject={selectedProject}
                // Editing replaces the turn and everything after it, so it is only
                // offered when the session is idle — a half-truncated transcript with
                // a live stream writing into it is not recoverable.
                onEditMessage={supportsMessageEditing && !isProcessing && !terminalOwned ? beginEditMessage : undefined}
                onForkFromMessage={supportsSessionForking && !terminalOwned ? handleForkFromMessage : undefined}
                onLoadFullTranscript={loadFullTranscript}
              />
              </WorkspacePdfPreviewProvider>
              </NativeDshSendContext.Provider>
            </IntelligentReplyDraftContext.Provider>
          </TranscriptSessionContext.Provider>
        </MarkdownWorkspaceContext.Provider>

        <div className="chat-input-dock relative flex-shrink-0"
          data-reading={readingHistory && !editingAnchorId && !input && !attachedFiles.length
            && !terminalComposer.composerProps.hasPendingAttachments && !queuedDraft && !pendingPermissionRequests.length}>
          {isUserScrolledUp && chatMessages.length > 0 && !showingQuestionContext && (
            <div className="pointer-events-none absolute -top-11 left-0 right-0 z-20 flex justify-center">
              <button
                type="button"
                onClick={scrollToBottomAndReset}
                aria-label={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
                className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border/50 bg-card text-muted-foreground shadow-sm transition-all duration-200 hover:bg-accent hover:text-foreground"
                title={t('input.scrollToBottom', { defaultValue: 'Scroll to bottom' })}
              >
                <ArrowDownIcon className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}

          {isActive && selectedSession && !editingAnchorId && !terminalComposer.composerProps.submissionPending && (
            <TranscriptQuoteButton key={selectedSession.id} transcriptRef={scrollContainerRef} textareaRef={textareaRef}
              setInput={setInput} />
          )}

          {isActive && !editingAnchorId && (
            <DshGoComposerActions key={currentSessionId || selectedSession?.id || 'new'}
              sessionId={currentSessionId || selectedSession?.id} provider={provider} draft={input}
              workspacePath={selectedProject?.fullPath || selectedProject?.path}
              hidden={isProcessing || terminalStarting || Boolean(terminalComposer.composerProps.submissionPending)} insertText={insertComposerText} />
          )}
          <ChatComposer
          draftRefinement={isActive && draftScope && !editingAnchorId ? {
            scope: draftScope,
            replaceDraft: replaceComposerDraft,
          } : undefined}
          statusExtras={isActive && <>
            {saveFailed && draftScope && <div role="status" className="flex w-full items-center justify-between gap-2 px-1 text-xs text-amber-700 dark:text-amber-400">
              {t('terminalChat.saveFailed', { defaultValue: 'Draft not synced' })}
              <button type="button" className="min-h-9 px-2 font-medium underline" onClick={() => retryDraftSave(draftScope)}>
                {t('terminalChat.retrySave', { defaultValue: 'Retry save' })}
              </button>
            </div>}
            <DshGoComposerStrip sessionId={currentSessionId || selectedSession?.id} />
            {!editingAnchorId && <DshGoPlacementActions key={currentSessionId || selectedSession?.id || 'new'} surface="composer.tools"
              sessionId={currentSessionId || selectedSession?.id} draft={input} hidden={isProcessing} />}
          </>}
          pendingPermissionRequests={pendingPermissionRequests}
          handlePermissionDecision={handlePermissionDecision}
          handleGrantToolPermission={handleGrantToolPermission}
          activity={sessionActivity}
          activityContent={provider === 'acp'
            ? <AcpReplyStatus agentId={selectedSession?.agentId} messages={chatMessages} running={isProcessing} isActive={isActive} />
            : undefined}
          isLoading={isProcessing}
          onAbortSession={handleAbortSession}
          permissionMode={permissionMode}
          availablePermissionModes={availablePermissionModes}
          onSelectPermissionMode={selectPermissionMode}
          providerLabel={selectedProviderLabel}
          effort={currentProviderEffort}
          availableEffortOptions={currentProviderEffortOptions}
          onSelectEffort={handleSelectComposerEffort}
          model={currentProviderModel}
          availableModelOptions={currentProviderModelOptions}
          onSelectModel={handleSelectComposerModel}
          modelsLoading={providerModelsLoading}
          tokenBudget={tokenBudget}
          onShowTokenUsage={showCostModal}
          isEditingSentMessage={Boolean(editingAnchorId)}
          onCancelEditMessage={cancelEditMessage}
          scheduledMessages={scheduledMessages}
          onScheduleMessage={handleScheduleMessage}
          onCancelScheduledMessage={cancelScheduledMessage}
          slashCommandsCount={slashCommandsCount}
          onToggleCommandMenu={handleToggleCommandMenu}
          hasInput={Boolean(input.trim())}
          onClearInput={handleClearInput}
          onSubmit={event => {
            if (terminalComposer.accountSwitching) event.preventDefault();
            else handleSubmit(event);
          }}
          isDragActive={isDragActive}
          queuedDraft={queuedDraft}
          onEditQueuedDraft={editQueuedDraft}
          onDeleteQueuedDraft={deleteQueuedDraft}
          attachedFiles={attachedFiles}
          onRemoveAttachment={(index) =>
            setAttachedFiles((previous) =>
              previous.filter((_, currentIndex) => currentIndex !== index),
            )
          }
          onReplaceAttachment={(original, replacement) =>
            setAttachedFiles((previous) => previous.map((file) => file === original ? replacement : file))
          }
          fileErrors={fileErrors}
          showFileDropdown={showFileDropdown}
          filteredFiles={filteredFiles}
          selectedFileIndex={selectedFileIndex}
          onSelectFile={selectFile}
          filteredCommands={filteredCommands}
          selectedCommandIndex={selectedCommandIndex}
          onCommandSelect={handleCommandSelect}
          onCloseCommandMenu={resetCommandMenuState}
          isCommandMenuOpen={showCommandMenu}
          frequentCommands={commandQuery ? [] : frequentCommands}
          getRootProps={getRootProps as (...args: unknown[]) => Record<string, unknown>}
          getInputProps={getInputProps as (...args: unknown[]) => Record<string, unknown>}
          openAttachmentPicker={openAttachmentPicker}
          inputHighlightRef={inputHighlightRef}
          renderInputWithMentions={renderInputWithMentions}
          textareaRef={textareaRef}
          input={input}
          onVoiceTranscript={handleVoiceTranscript}
          onInputChange={handleInputChange}
          onTextareaClick={handleTextareaClick}
          onTextareaKeyDown={handleKeyDown}
          onTextareaPaste={handlePaste}
          onTextareaScrollSync={syncInputOverlayScroll}
          onTextareaInput={handleTextareaInput}
          placeholder={t('input.placeholderDefault')}
          sendByCtrlEnter={sendByCtrlEnter}
          {...(provider === 'acp' ? {
            runtimeActions: (
              <ComposerModelMenu
                effort={currentProviderEffort}
                effortOptions={currentProviderEffortOptions}
                onSelectEffort={handleSelectComposerEffort}
                model={currentProviderModel}
                modelOptions={currentProviderModelOptions}
                onSelectModel={handleSelectComposerModel}
                modelsLoading={providerModelsLoading}
              />
            ),
            showCommands: false,
          } : {})}
          {...(terminalOwned ? terminalComposer.composerProps : {})}
          runtimeMoreActions={provider === 'codex' && selectedSession ? (
            <CodexAccountSwitch key={selectedSession.id} sessionId={selectedSession.id}
              busy={isProcessing || terminalComposer.accountBusy || terminalStarting}
              onSwitchingChange={terminalComposer.setAccountReconnectPending} onConnected={onTerminalReconnect} />
          ) : terminalOwned ? terminalComposer.composerProps.runtimeMoreActions : undefined}
          submissionPending={terminalStarting || terminalComposer.accountSwitching
            || (terminalOwned && terminalComposer.composerProps.submissionPending)}
          />
        </div>
      </div>

      <CommandResultModal
        payload={commandModalPayload}
        onClose={closeCommandModal}
        providerModelCatalog={providerModelCatalog}
        providerModelActions={providerModelActions}
        activeProvider={provider}
        activeProviderModel={currentProviderModel}
        currentSessionId={currentSessionId || selectedSession?.id || null}
        onSelectProviderModel={selectProviderModel}
      />
    </PermissionContext.Provider>
  );
}

export default React.memo(ChatInterface);
