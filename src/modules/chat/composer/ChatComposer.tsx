import { useTranslation, useTranslation as useUiTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  RefObject,
  TouchEvent,
} from 'react';
import { PlusIcon, PaperclipIcon, ImagePlusIcon, MessageSquareIcon, XIcon, Loader2, MoreHorizontal, PencilIcon } from 'lucide-react';

import { PopupDetails } from '@/shared/ui';
import { useVoiceInput } from '@/modules/chat/hooks/useVoiceInput';
import { useVoiceAvailable } from '@/modules/chat/hooks/useVoiceAvailable';
import { CHAT_INLINE_TEXT_BYTES, MAX_CHAT_DRAFT_BYTES } from '@/shared/constants';
import { chatDraftBytes } from '@/shared/utils';
import type { QueuedDraft, ScheduledMessage, SlashCommand,SessionActivity,PendingPermissionRequest,PermissionMode,ProviderModelOption } from '@/shared/types';
import {
  PromptInput,
  PromptInputHeader,
  PromptInputBody,
  PromptInputTextarea,
  PromptInputFooter,
  PromptInputTools,
  PromptInputButton,
  PromptInputSubmit,
} from '@/modules/chat/composer/PromptInput';
import CommandMenu from '@/modules/chat/composer/CommandMenu';
import ActivityIndicator from '@/modules/chat/composer/ActivityIndicator';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import { DraftRefinementButton } from '@/modules/chat/composer/DraftRefinementButton';
import VoiceInputButton from '@/modules/chat/composer/VoiceInputButton';
import PermissionRequestsBanner from '@/modules/chat/composer/PermissionRequestsBanner';
import TokenUsageSummary from '@/modules/chat/composer/TokenUsageSummary';
import { ComposerMotionFrame } from '@/modules/chat/composer/ComposerMotionFrame';
import QueuedMessageCard from '@/modules/chat/composer/QueuedMessageCard';
import { ScheduleMessagePopover } from '@/modules/chat/composer/ScheduleMessagePopover';
import { ScheduledMessageList } from '@/modules/chat/composer/ScheduledMessageList';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import ComposerPermissionMenu from '@/modules/chat/composer/ComposerPermissionMenu';

type MentionableFile = {
  name: string;
  path: string;
};

type ChatComposerProps = {
  /** Optional presentation supplied by a session transport; editing stays in this composer. */
  activityContent?: ReactNode;
  /** Usage and quick utilities supplied by the active conversation. */
  statusExtras?: ReactNode;
  /** Allows a draft-only edit to be applied within the current chat scope. */
  draftRefinement?: {
    scope: string;
    replaceDraft: (expected: string, text: string) => boolean;
  };
  attachmentContent?: ReactNode;
  runtimeActions?: ReactNode;
  runtimeMoreActions?: ReactNode;
  terminalAction?: ReactNode;
  feedbackContent?: ReactNode;
  hasPendingAttachments?: boolean;
  submissionPending?: boolean;
  showCommands?: boolean;
  onDraftEdit?: () => void;
  pendingPermissionRequests: PendingPermissionRequest[];
  handlePermissionDecision: (
    requestIds: string | string[],
    decision: { allow?: boolean; message?: string; rememberEntry?: string | null; updatedInput?: unknown },
  ) => void;
  handleGrantToolPermission: (suggestion: { entry: string; toolName: string }) => { success: boolean };
  activity: SessionActivity | null;
  isLoading: boolean;
  onAbortSession: () => void;
  canQueueWhileRunning?: boolean;
  terminalBusy?: boolean;
  onSteer?: (text: string) => void;
  queueContent?: ReactNode;
  permissionMode: PermissionMode;
  availablePermissionModes: PermissionMode[];
  onSelectPermissionMode: (mode: PermissionMode) => void;
  providerLabel: string;
  effort: string;
  availableEffortOptions: NonNullable<ProviderModelOption['effort']>['values'];
  onSelectEffort: (effort: string) => void;
  model: string;
  availableModelOptions: ProviderModelOption[];
  onSelectModel: (model: string) => void;
  modelsLoading: boolean;
  tokenBudget: Record<string, unknown> | null;
  onShowTokenUsage: () => void;
  slashCommandsCount: number;
  onToggleCommandMenu: () => void;
  hasInput: boolean;
  onClearInput: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement> | MouseEvent<HTMLButtonElement> | TouchEvent<HTMLButtonElement>) => void;
  isDragActive: boolean;
  queuedDraft: QueuedDraft | null;
  /** Set while the composer is replacing an already-sent message. */
  isEditingSentMessage: boolean;
  onCancelEditMessage: () => void;
  /** Messages waiting to be sent to this session later. */
  scheduledMessages: ScheduledMessage[];
  onScheduleMessage: (scheduledFor: Date) => void;
  onCancelScheduledMessage: (id: string) => void;
  onEditQueuedDraft: () => void;
  onDeleteQueuedDraft: () => void;
  attachedFiles: File[];
  onRemoveAttachment: (index: number) => void;
  onReplaceAttachment?: (original: File, replacement: File) => void;
  fileErrors: Map<string, string>;
  showFileDropdown: boolean;
  filteredFiles: MentionableFile[];
  selectedFileIndex: number;
  onSelectFile: (file: MentionableFile) => void;
  filteredCommands: SlashCommand[];
  selectedCommandIndex: number;
  onCommandSelect: (command: SlashCommand, index: number, isHover: boolean) => void;
  onCloseCommandMenu: () => void;
  isCommandMenuOpen: boolean;
  frequentCommands: SlashCommand[];
  getRootProps: (...args: unknown[]) => Record<string, unknown>;
  getInputProps: (...args: unknown[]) => Record<string, unknown>;
  openAttachmentPicker: () => void;
  inputHighlightRef: RefObject<HTMLDivElement>;
  renderInputWithMentions: (text: string) => ReactNode;
  textareaRef: RefObject<HTMLTextAreaElement>;
  input: string;
  onVoiceTranscript?: (text: string, send?: boolean) => void;
  onInputChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onTextareaClick: (event: MouseEvent<HTMLTextAreaElement>) => void;
  onTextareaKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onTextareaPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onTextareaScrollSync: (target: HTMLTextAreaElement) => void;
  onTextareaInput: (event: FormEvent<HTMLTextAreaElement>) => void;
  placeholder: string;
  sendByCtrlEnter?: boolean;
};

/**
 * Rendered by chat's ChatInterface as the whole input area: textarea, pending
 * attachments, queued message, permission banner, voice input and the
 * model/permission popovers that drive the next turn.
 */
export default function ChatComposer({
  activityContent,
  statusExtras,
  draftRefinement,
  attachmentContent,
  runtimeActions,
  runtimeMoreActions,
  terminalAction,
  feedbackContent,
  hasPendingAttachments,
  submissionPending = false,
  showCommands = true,
  onDraftEdit,
  pendingPermissionRequests,
  handlePermissionDecision,
  handleGrantToolPermission,
  activity,
  isLoading,
  onAbortSession,
  canQueueWhileRunning = true,
  terminalBusy = false,
  onSteer,
  queueContent,
  permissionMode,
  availablePermissionModes,
  onSelectPermissionMode,
  providerLabel,
  effort,
  availableEffortOptions,
  onSelectEffort,
  model,
  availableModelOptions,
  onSelectModel,
  modelsLoading,
  tokenBudget,
  onShowTokenUsage,
  slashCommandsCount,
  onToggleCommandMenu,
  hasInput,
  onClearInput,
  onSubmit,
  isDragActive,
  queuedDraft,
  isEditingSentMessage,
  onCancelEditMessage,
  scheduledMessages,
  onScheduleMessage,
  onCancelScheduledMessage,
  onEditQueuedDraft,
  onDeleteQueuedDraft,
  attachedFiles,
  onRemoveAttachment,
  onReplaceAttachment,
  fileErrors,
  showFileDropdown,
  filteredFiles,
  selectedFileIndex,
  onSelectFile,
  filteredCommands,
  selectedCommandIndex,
  onCommandSelect,
  onCloseCommandMenu,
  isCommandMenuOpen,
  frequentCommands,
  getRootProps,
  getInputProps,
  openAttachmentPicker,
  inputHighlightRef,
  renderInputWithMentions,
  textareaRef,
  input,
  onVoiceTranscript,
  onInputChange,
  onTextareaClick,
  onTextareaKeyDown,
  onTextareaPaste,
  onTextareaScrollSync,
  onTextareaInput,
  placeholder,
  sendByCtrlEnter,
}: ChatComposerProps) {
  const { t: tUi } = useUiTranslation('common');

  const { t } = useTranslation('chat');
  const draftBytes = useMemo(() => chatDraftBytes(input), [input]);
  const fileDropdownRef = useRef<HTMLDivElement | null>(null);
  const selectedFileRef = useRef<HTMLDivElement | null>(null);
  const commandMenuPosition = useMemo(() => {
    if (!isCommandMenuOpen) {
      return { top: 0, left: 16, bottom: 90 };
    }
    const textareaRect = textareaRef.current?.getBoundingClientRect();
    return {
      top: textareaRect ? Math.max(16, textareaRect.top - 316) : 0,
      left: textareaRect ? textareaRect.left : 16,
      bottom: textareaRect ? window.innerHeight - textareaRect.top + 8 : 90,
    };
  }, [isCommandMenuOpen, textareaRef]);

  useEffect(() => {
    const dropdown = fileDropdownRef.current;
    const selectedFile = selectedFileRef.current;
    if (!showFileDropdown || !dropdown || !selectedFile) {
      return;
    }

    const itemTop = selectedFile.offsetTop;
    const itemBottom = itemTop + selectedFile.offsetHeight;
    const visibleTop = dropdown.scrollTop;
    const visibleBottom = visibleTop + dropdown.clientHeight;

    if (itemTop < visibleTop) {
      dropdown.scrollTop = itemTop;
    } else if (itemBottom > visibleBottom) {
      dropdown.scrollTop = itemBottom - dropdown.clientHeight;
    }
  }, [selectedFileIndex, showFileDropdown]);

  // Voice state is hosted here (not in the mic button) so the main Send button can stop
  // recording and send the transcript in one tap, the way the mic button drops it in the box.
  const serverVoiceAvailable = useVoiceAvailable();
  const photoInputRef = useRef<HTMLInputElement>(null);
  // Retains actionable microphone failures long enough to read on a phone.
  const [voiceError, setVoiceError] = useState<string | null>(null);
  // Keep file and photo choices inside the composer so mobile viewports cannot cover them.
  const [attachmentChoicesOpen, setAttachmentChoicesOpen] = useState(false);
  const voiceErrorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVoiceError = useCallback((msg: string) => {
    setVoiceError(msg);
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
    voiceErrorTimer.current = setTimeout(() => setVoiceError(null), 7000);
  }, []);
  useEffect(() => () => {
    if (voiceErrorTimer.current) clearTimeout(voiceErrorTimer.current);
  }, []);
  const noopTranscript = useCallback(() => {}, []);
  const { state: voiceState, preview: voicePreview, toggle: voiceToggle, stop: voiceStop } = useVoiceInput(
    onVoiceTranscript ?? noopTranscript,
    handleVoiceError,
    serverVoiceAvailable,
  );
  const isRecording = voiceState === 'recording';
  const isTranscribing = voiceState === 'transcribing';

  // Detect if the AskUserQuestion interactive panel is active
  const hasQuestionPanel = pendingPermissionRequests.some(
    (r) => r.toolName === 'AskUserQuestion'
  );

  // Hide the thinking/status bar while any permission request is pending
  const hasPendingPermissions = pendingPermissionRequests.length > 0;
  const hasAttachments = hasPendingAttachments ?? attachedFiles.length > 0;

  const hasQueuedDraft = Boolean(queuedDraft);
  const canQueueDraft = canQueueWhileRunning && isLoading && Boolean(input.trim() || hasAttachments);
  const waitingHint = onSteer ? t('terminalChat.followUpHint') : t('terminalChat.waitToSend', { defaultValue: 'Write now, send after this turn' });
  const submitHint = canQueueDraft
    ? hasQueuedDraft
      ? t('input.hintText.updateQueued', { defaultValue: 'Enter to update queued message' })
      : t('input.hintText.queue', { defaultValue: 'Enter to queue your next message' })
    : sendByCtrlEnter
      ? t('input.hintText.ctrlEnter')
      : t('input.hintText.enter');
  const showStop = isLoading && !terminalBusy;
  const submitAriaLabel = showStop ? t('input.stop')
    : submissionPending ? t('terminalChat.states.sending')
      : isTranscribing ? t('voice.transcribing') : onSteer && !isRecording ? t('terminalChat.queue') : t('input.send');
  const showFollowUp = Boolean(onSteer && !isRecording && !isTranscribing);
  const sendDisabled = submissionPending || isTranscribing || (!isRecording && !input.trim() && !hasAttachments);
  // Keep the mobile keyboard up until the click. Blurring on pointer down can
  // move the target before the browser finishes dispatching a tap.
  const keepEditorFocus = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button === 0 && document.activeElement === textareaRef.current) event.preventDefault();
  };

  return (
    <div className="chat-composer-shell relative flex-shrink-0 px-2 pb-2 pt-0 sm:px-4 sm:pb-4 md:px-4 md:pb-6">
      <div className="mx-auto mb-1 flex min-w-0 max-w-[var(--chat-column,54.25rem)] flex-wrap items-center gap-x-2 empty:hidden">
        {!hasPendingPermissions && (activityContent || <ActivityIndicator activity={activity} onAbort={onAbortSession} />)}
        {statusExtras}
      </div>

      {pendingPermissionRequests.length > 0 && (
        <div className="mx-auto mb-3 max-w-[var(--chat-column,54.25rem)]">
          <PermissionRequestsBanner
            pendingPermissionRequests={pendingPermissionRequests}
            handlePermissionDecision={handlePermissionDecision}
            handleGrantToolPermission={handleGrantToolPermission}
          />
        </div>
      )}

      <ScheduledMessageList
        scheduledMessages={scheduledMessages}
        onCancel={onCancelScheduledMessage}
      />

      {isEditingSentMessage && (
        <div className="mx-auto mb-2 flex max-w-[var(--chat-column,54.25rem)] items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
          <PencilIcon className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="min-w-0 flex-1">
            {t('composer.editing.title')}
            {' — '}
            <span className="text-muted-foreground">{t('composer.editing.filesNotReverted')}</span>
          </span>
          <button
            type="button"
            onClick={onCancelEditMessage}
            className="shrink-0 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('composer.editing.cancel')}
          </button>
        </div>
      )}

      <ComposerMotionFrame area="queue">
        {queueContent}
        {queuedDraft && (
          <QueuedMessageCard
            content={queuedDraft.content}
            attachmentCount={
              queuedDraft.uploadedAttachments?.length ?? queuedDraft.attachments.length
            }
            onEdit={onEditQueuedDraft}
            onDelete={onDeleteQueuedDraft}
          />
        )}
      </ComposerMotionFrame>

      {!hasQuestionPanel && <div className="relative mx-auto max-w-[var(--chat-column,54.25rem)]">
        {showFileDropdown && filteredFiles.length > 0 && (
          <div
            ref={fileDropdownRef}
            className="absolute bottom-full left-0 right-0 z-50 mb-2 max-h-48 overflow-y-auto rounded-xl border border-border/50 bg-card/95 shadow-lg backdrop-blur-md"
          >
            {filteredFiles.map((file, index) => (
              <div
                key={file.path}
                ref={index === selectedFileIndex ? selectedFileRef : undefined}
                className={`cursor-pointer touch-manipulation border-b border-border/30 px-4 py-3 last:border-b-0 ${
                  index === selectedFileIndex
                    ? 'bg-primary/8 text-primary'
                    : 'text-foreground hover:bg-accent/50'
                }`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file);
                }}
              >
                <div className="text-sm font-medium">{file.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{file.path}</div>
              </div>
            ))}
          </div>
        )}

        {showCommands && <CommandMenu
          commands={filteredCommands}
          selectedIndex={selectedCommandIndex}
          onSelect={onCommandSelect}
          onClose={onCloseCommandMenu}
          position={commandMenuPosition}
          isOpen={isCommandMenuOpen}
          frequentCommands={frequentCommands}
        />}

        <PromptInput
          onSubmit={onSubmit as (event: FormEvent<HTMLFormElement>) => void}
          status={showStop ? 'streaming' : submissionPending ? 'submitted' : 'ready'}
          {...getRootProps()}
        >
          {isDragActive && (
            <div className="absolute inset-0 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/50 bg-primary/15">
              <div className="rounded-xl border border-border/30 bg-card p-4 shadow-lg">
                <svg className="mx-auto mb-2 h-8 w-8 text-primary" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
                  />
                </svg>
                <p className="text-sm font-medium">{tUi('interfaceText.dropFilesHere_77348', { defaultValue: "Drop files here" })}</p>
              </div>
            </div>
          )}

          {hasAttachments && (
            <PromptInputHeader>
              <div className="flex max-h-36 min-w-0 flex-wrap gap-1.5 overflow-y-auto px-1 py-0.5">
                {attachmentContent ?? attachedFiles.map((file, index) => (
                  <ComposerAttachment
                    key={`${file.name}-${file.lastModified}-${index}`}
                    file={file}
                    onRemove={() => onRemoveAttachment(index)}
                    onReplace={onReplaceAttachment && ((replacement) => onReplaceAttachment(file, replacement))}
                    error={fileErrors.get(file.name)}
                  />
                ))}
              </div>
            </PromptInputHeader>
          )}

          {Array.from(fileErrors.entries()).filter(([name]) => !attachedFiles.some((file) => file.name === name)).map(([name, error]) => (
            <p key={name} role="alert" className="mx-3 mt-2 text-xs text-destructive">{name}: {error}</p>
          ))}

          <input {...getInputProps()} />
          {/* Keep the paperclip's input ref while sharing dropzone's attachment handling. */}
          <input {...getInputProps()} ref={photoInputRef} accept="image/*" aria-hidden="true" />

          {(voiceState !== 'idle' || voiceError) && (
            <div role={voiceError ? 'alert' : 'status'} className={`mx-3 mt-3 rounded-xl px-3 py-2 text-xs leading-5 ${voiceError ? 'bg-destructive/10 text-destructive' : 'bg-primary/5 text-primary'}`}>
              {voiceError || voicePreview || (isRecording
                ? t('voice.listening', { defaultValue: 'Listening… Tap the microphone to finish.' })
                : t('voice.transcribing'))}
            </div>
          )}
          <ComposerMotionFrame area="draft">
            <PromptInputBody>
              <div ref={inputHighlightRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
                <div className="chat-input-placeholder block w-full whitespace-pre-wrap break-words px-4 py-2 text-sm leading-6 text-transparent">
                  {renderInputWithMentions(input)}
                </div>
              </div>

              <PromptInputTextarea
                ref={textareaRef}
                dir="auto"
                value={input}
                disabled={submissionPending}
                onChange={(event) => { onInputChange(event); onDraftEdit?.(); }}
                onClick={onTextareaClick}
                onKeyDown={onTextareaKeyDown}
                onPaste={onTextareaPaste}
                onScroll={(event) => onTextareaScrollSync(event.target as HTMLTextAreaElement)}
                onInput={onTextareaInput}
                placeholder={terminalBusy ? waitingHint : placeholder}
                rows={1}
              />
            </PromptInputBody>
          </ComposerMotionFrame>

        {draftBytes > CHAT_INLINE_TEXT_BYTES && input.trim() && (
          <p className="mx-4 mt-1 text-xs text-muted-foreground">
            {t(draftBytes > MAX_CHAT_DRAFT_BYTES ? 'input.textAttachmentTooLarge' : 'input.textAttachmentHint')}
          </p>
        )}

        {attachmentChoicesOpen && <div className="composer-attachment-choices flex flex-wrap gap-2 border-t border-border/20 px-3 py-2">
          <button type="button" disabled={submissionPending} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"
            onClick={() => { setAttachmentChoicesOpen(false); openAttachmentPicker(); }}>
            <PaperclipIcon className="size-4" aria-hidden />{t('input.attachFiles')}
          </button>
          <button type="button" disabled={submissionPending} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50"
            onClick={() => {
              setAttachmentChoicesOpen(false);
              if (photoInputRef.current) {
                photoInputRef.current.value = '';
                photoInputRef.current.click();
              }
            }}>
            <ImagePlusIcon className="size-4" aria-hidden />{t('input.attachPhotos')}
          </button>
        </div>}

        <PromptInputFooter data-recording={isRecording || isTranscribing} data-follow-up={showFollowUp || undefined} className="flex-wrap gap-y-1">
          <PromptInputTools className="min-w-0 flex-1 flex-wrap">
            <PromptInputButton aria-label={t('input.addAttachments', { defaultValue: 'Add attachments' })}
              aria-expanded={attachmentChoicesOpen} onClick={() => setAttachmentChoicesOpen(open => !open)}>
              <PlusIcon className="size-5 transition-transform" aria-hidden
                style={{ transform: attachmentChoicesOpen ? 'rotate(45deg)' : undefined }} />
            </PromptInputButton>

            {onVoiceTranscript && (isRecording || isTranscribing) && (
              <VoiceInputButton state={voiceState} onToggle={voiceToggle} />
            )}

            {draftRefinement && (
              <DraftRefinementButton key={draftRefinement.scope} draft={input}
                disabled={Boolean(submissionPending || isRecording || isTranscribing)}
                replaceDraft={draftRefinement.replaceDraft} />
            )}

            {showCommands && <PromptInputButton
              tooltip={{ content: t('input.showAllCommands') }}
              onClick={onToggleCommandMenu}
              className="relative"
              aria-label={t('input.showAllCommands')}
            >
              <MessageSquareIcon />
              {slashCommandsCount > 0 && (
                <span
                  className="absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground"
                >
                  {slashCommandsCount}
                </span>
              )}
            </PromptInputButton>}

            {hasInput && (
              <PromptInputButton
                tooltip={{ content: t('input.clearInput', { defaultValue: 'Clear input' }) }}
                onClick={onClearInput}
                className="hidden sm:flex"
              >
                <XIcon />
              </PromptInputButton>
            )}

            {runtimeActions ?? <ComposerModelMenu
              effort={effort}
              effortOptions={availableEffortOptions}
              onSelectEffort={onSelectEffort}
              model={model}
              modelOptions={availableModelOptions}
              onSelectModel={onSelectModel}
              modelsLoading={modelsLoading}
            />}
          </PromptInputTools>

          <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {terminalAction}
            {(!runtimeActions || runtimeMoreActions || tokenBudget || onVoiceTranscript) && (
              <PopupDetails className="relative">
                <summary
                  aria-label={t('input.moreActions', { defaultValue: 'More actions' })}
                  className="flex size-9 cursor-pointer list-none items-center justify-center rounded-lg text-muted-foreground hover:bg-accent [&::-webkit-details-marker]:hidden"
                >
                  <MoreHorizontal className="size-4" aria-hidden />
                </summary>
                <div className="absolute bottom-full right-0 z-30 mb-2 flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-md">
                  {tokenBudget && <TokenUsageSummary usage={tokenBudget} onClick={onShowTokenUsage} />}
                  {onVoiceTranscript && !isRecording && !isTranscribing && (
                    <VoiceInputButton state={voiceState} onToggle={voiceToggle} />
                  )}
                  {runtimeMoreActions}
                  {!runtimeActions && <>
                    <ScheduleMessagePopover disabled={!input.trim()} onSchedule={onScheduleMessage} />
                    <ComposerPermissionMenu
                      permissionMode={permissionMode}
                      permissionModes={availablePermissionModes}
                      onSelectPermissionMode={onSelectPermissionMode}
                      providerLabel={providerLabel}
                    />
                  </>}
                </div>
              </PopupDetails>
            )}

            {showFollowUp && <button type="button" disabled={sendDisabled} onMouseDown={keepEditorFocus}
              title={t('terminalChat.steerHint')} onClick={() => onSteer?.(input)}
              className="h-10 min-w-12 rounded-xl px-2 text-sm font-medium text-primary transition-colors hover:bg-accent active:bg-accent disabled:text-muted-foreground disabled:opacity-60">
              {t('terminalChat.steer')}
            </button>}
            <PromptInputSubmit
              onMouseDown={keepEditorFocus}
              onClick={
                showStop ? onAbortSession
                  : isRecording ? (e: MouseEvent<HTMLButtonElement>) => {
                      e.preventDefault();
                      voiceStop({ send: true });
                    } : undefined
              }
              disabled={!showStop && sendDisabled}
              aria-label={submitAriaLabel}
              aria-busy={!showStop && (submissionPending || isTranscribing)}
              type={showStop || submissionPending ? "button" : "submit"}
              title={showFollowUp ? t('terminalChat.queueHint') : submitAriaLabel}
              className={showFollowUp ? 'chat-composer-send h-10 w-auto min-w-14 px-3 text-sm' : 'chat-composer-send h-10 w-10 sm:h-10 sm:w-10'}
            >
              {!showStop && (submissionPending || isTranscribing) ? (
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
              ) : showFollowUp ? t('terminalChat.queue') : undefined}
            </PromptInputSubmit>
          </div>

          {!terminalBusy && <div
            className={`chat-composer-shortcuts order-last hidden basis-full px-2 text-center text-xs leading-4 text-muted-foreground transition-opacity duration-200 lg:block ${
              input.trim() && !canQueueDraft ? 'opacity-0' : 'opacity-100'
            }`}
          >
            {submitHint}
          </div>}
        </PromptInputFooter>
      </PromptInput>
      </div>}
      {feedbackContent}
    </div>
  );
}
