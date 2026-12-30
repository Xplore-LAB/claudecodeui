import { useCallback, useEffect, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { Brain, SlidersHorizontal, Terminal } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { useTranslation } from 'react-i18next';

import { shouldRequestVisualReply } from '@/shared/uiPreferences';
import { api, ApiRequestError, readApiJson } from '@/shared/api';
import { hydrateChatDrafts, readDraftText, writeDraftText } from '@/shared/chatDrafts';
import { MAX_ATTACHMENT_COUNT } from '@/shared/constants';
import type { CodexQuotaWindow, LLMProvider, ProviderModelOption, TerminalFollowUp, TerminalMessageUpdate } from '@/shared/types';
import { createUuid, prepareChatDraft } from '@/shared/utils';
import { fetchTerminalActivity, useTerminalActivity } from '@/modules/chat/hooks/useTerminalActivity';
import { useTerminalAttachments } from '@/modules/chat/hooks/useTerminalAttachments';
import ComposerAttachment from '@/modules/chat/composer/ComposerAttachment';
import { ComposerModelTrigger } from '@/modules/chat/composer/ComposerMenuPrimitives';
import ComposerModelMenu from '@/modules/chat/composer/ComposerModelMenu';
import { PromptInputButton } from '@/modules/chat/composer/PromptInput';
import { ComposerDialog } from '@/modules/chat/composer/ComposerDialog';
import TerminalReplyStatus from '@/modules/chat/composer/TerminalReplyStatus';
import { TerminalQueue } from '@/modules/chat/composer/TerminalQueue';
import type ChatComposer from '@/modules/chat/composer/ChatComposer';
import { clearTerminalSubmissionRequest, terminalDraftFingerprint, terminalSubmissionRequest } from '@/modules/chat/utils/terminalSubmissionRequest';

type TerminalComposerOptions = {
  sessionId: string | null;
  workspaceLabel?: string;
  tokenBudget?: Record<string, unknown> | null;
  enabled: boolean;
  provider?: LLMProvider;
  onSent: () => void;
  onOpenTerminal?: () => void;
  isActive?: boolean;
  onMessageState?: (update: TerminalMessageUpdate) => void;
};

/** Used by ChatInterface to connect the default composer to an existing CLI, keeping one editor. */
export function useTerminalChatComposer({ sessionId, enabled, provider, workspaceLabel, tokenBudget, onSent, onOpenTerminal, isActive = true, onMessageState }: TerminalComposerOptions) {
  const { t, i18n } = useTranslation('chat');
  const visualLocale = i18n?.resolvedLanguage ?? i18n?.language;
  const scope = sessionId ?? '';
  // A late delivery response must not disable or clear a different session's editor.
  const [delivery, setDelivery] = useState<Record<string, { sending: boolean; error: string }>>({});
  // Each label reflects a change acknowledged by its own live Codex process.
  const [confirmedModels, setConfirmedModels] = useState<Record<string, { model: string; effort?: string; observedAt?: number }>>({});
  // Fetch options from the selected Codex session when the user opens its menu.
  const [catalog, setCatalog] = useState<{ scope: string; options: ProviderModelOption[]; loading: boolean; unavailable: boolean } | null>(null);
  // Keep command surfaces scoped to the conversation that opened them.
  const [modelRequest, setModelRequest] = useState<{ scope: string; sequence: number }>();
  const [statusRequest, setStatusRequest] = useState<{ scope: string; windows?: CodexQuotaWindow[] }>();
  const statusOpen = statusRequest?.scope === scope;
  useEffect(() => {
    if (!statusOpen || !isActive || !enabled) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await api.providers.codexQuota(controller.signal);
        const { data } = await readApiJson<{ data: { windows: CodexQuotaWindow[] } }>(response);
        if (!controller.signal.aborted) setStatusRequest({ scope, windows: data?.windows ?? [] });
      } catch {
        if (!controller.signal.aborted) setStatusRequest({ scope, windows: [] });
      }
    })();
    return () => controller.abort();
  }, [enabled, isActive, scope, statusOpen]);
  const catalogRequest = useRef<AbortController | null>(null);
  useEffect(() => () => catalogRequest.current?.abort(), [scope, enabled, isActive]);
  const sending = delivery[scope]?.sending ?? false;
  const error = delivery[scope]?.error ?? '';
  // A receipt belongs to this visit and is set only after a positive server response.
  const [receipt, setReceipt] = useState<{ scope: string; kind: 'queued' | 'steered' | 'sent' } | null>(null);
  if (receipt && (receipt.scope !== scope || !enabled || !isActive || sending || error)) setReceipt(null);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(null), 1700);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  const { activity, markSubmitted, refresh } = useTerminalActivity(scope, enabled && isActive, onSent);
  // A visit ends even if the user switches away and back before a status check finishes.
  const activeVisit = useRef<{ scope: string } | null>(null);
  useEffect(() => {
    activeVisit.current = isActive && enabled ? { scope } : null;
    return () => { activeVisit.current = null; };
  }, [scope, isActive, enabled]);
  const sendingRef = useRef(new Set<string>());
  // Disable the composer for the conversation whose native terminal is reconnecting.
  const [switchingAccount, setSwitchingAccount] = useState<string | null>(null);
  const accountSwitching = switchingAccount === scope;
  const requestsRef = useRef(new Map<string, { message: string; id: string }>());
  const retryRef = useRef(new Map<string, { draft: string; direct: boolean; attachmentIds: string[]; followUp?: TerminalFollowUp }>());
  const attachments = useTerminalAttachments(scope);
  const setError = useCallback((message: string) => setDelivery((previous) => ({ ...previous,
    [scope]: { sending: previous[scope]?.sending ?? false, error: message } })), [scope]);
  const addFiles = (files: File[]) => {
    if (!enabled || !sessionId || sendingRef.current.has(scope)) return;
    if (attachments.entries.length + files.length > MAX_ATTACHMENT_COUNT) {
      setError(t('terminalChat.tooManyAttachments')); return;
    }
    attachments.add(files);
    setError('');
  };
  const { getRootProps, getInputProps, open, isDragActive } = useDropzone({
    noClick: true, noKeyboard: true, disabled: sending || !enabled,
    onDrop: addFiles,
  });
  useEffect(() => { if (enabled && isActive) void hydrateChatDrafts(); }, [enabled, isActive, sessionId]);

  const canStop = ['running', 'action_required', 'awaiting'].includes(activity.state);
  const checkBeforeSend = canStop || activity.state === 'offline';
  const canFollowUp = provider === 'codex' && activity.state === 'running' && Array.isArray(activity.queue);
  const submit = useCallback(async (originalDraft: string, directCardReply = false, intent?: TerminalFollowUp) => {
    if (!enabled || !sessionId || (!originalDraft.trim() && (directCardReply || attachments.entries.length === 0))
      || sendingRef.current.has(scope)) return false;
    const draft = prepareChatDraft(originalDraft, t('input.textAttachmentMessage'));
    if (!draft) { setError(t('input.textAttachmentTooLarge')); return false; }
    const message = draft.message.trim();
    let followUp = intent ?? (canFollowUp && !directCardReply ? 'queue' : undefined);
    if (followUp && /^[!/]/.test(message) && !/^\/ui\s+\S/.test(message)) {
      setError(t('terminalChat.commandBusy'));
      return false;
    }
    const attachmentIds = directCardReply ? [] : attachments.entries.map((entry) => entry.id);
    if (draft.attachment && attachmentIds.length >= MAX_ATTACHMENT_COUNT) {
      setError(t('input.textAttachmentNeedsSlot'));
      return false;
    }
    const generated = draft.attachment
      ? { key: terminalDraftFingerprint(originalDraft), file: draft.attachment }
      : undefined;
    const hasUploads = attachmentIds.length > 0 || Boolean(generated);
    retryRef.current.delete(scope);
    sendingRef.current.add(scope);
    setDelivery((previous) => ({ ...previous, [scope]: { sending: true, error: '' } }));
    const submittingVisit = activeVisit.current;
    const controller = new AbortController();
    let timeout: number | undefined;
    let display: Omit<TerminalMessageUpdate, 'state'> | undefined;
    try {
      if (checkBeforeSend || followUp) {
        // A tap can race the last reply. Queue becomes a normal send only
        // once the turn is over. Steering must never silently start a new turn.
        const visit = activeVisit.current;
        if (visit?.scope !== scope) return false;
        timeout = window.setTimeout(() => controller.abort(), 4000);
        const fresh = await fetchTerminalActivity(sessionId, controller.signal).catch(() => null);
        window.clearTimeout(timeout);
        if (activeVisit.current !== visit) return false;
        if (!controller.signal.aborted && fresh && ['completed', 'interrupted', 'failed', 'stopped'].includes(fresh.state)) {
          if (followUp === 'steer' || (followUp && fresh.queue?.length)) {
            refresh();
            setError(t('terminalChat.turnChanged'));
            return false;
          }
          followUp = undefined;
        } else if (!followUp || controller.signal.aborted || fresh?.state !== 'running' || !Array.isArray(fresh.queue)) {
          setError(fresh?.state === 'action_required' ? t('terminalChat.confirmBeforeSend')
            : fresh?.state === 'running' || fresh?.state === 'awaiting' ? t('terminalChat.busyBeforeSend')
              : t('terminalChat.checkFailed'));
          return false;
        }
      }
      timeout = window.setTimeout(() => controller.abort(), hasUploads ? 60_000 : 15_000);
      const uploaded = hasUploads ? await attachments.upload(controller.signal, generated) : [];
      if (hasUploads) {
        window.clearTimeout(timeout);
        if (controller.signal.aborted) throw new Error(t('terminalChat.failed'));
        timeout = window.setTimeout(() => controller.abort(), 15_000);
      }
      const identity = uploaded.length ? JSON.stringify([message, uploaded]) : message;
      const previousRequest = requestsRef.current.get(scope);
      const request = previousRequest?.message === identity
        ? previousRequest : { message: identity, id: terminalSubmissionRequest(sessionId, identity).id };
      requestsRef.current.set(scope, request);
      const timestamp = Date.now() + (activity.clockOffsetMs ?? 0);
      const images = uploaded.filter((file) => ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.mimeType || '') || /\.(gif|jpe?g|png|webp)$/i.test(file.path || ''));
      if (followUp !== 'queue') {
        display = { sessionId, requestId: request.id, content: message, timestamp,
          ...(uploaded.length ? { images, files: uploaded.filter((file) => !images.includes(file)) } : {}) };
        onMessageState?.({ ...display, state: 'sending' });
      }
      const response = await api.terminalMessage(sessionId, message, request.id, {
        signal: controller.signal, followUp, intelligentUi: shouldRequestVisualReply(message), visualLocale, ...(uploaded.length ? { attachments: uploaded } : {}),
      });
      const result = await readApiJson<{ data: { delivered: boolean; queued?: boolean; submittedAt?: number } }>(response);
      const queued = result.data?.queued === true;
      if (!queued && result.data?.delivered !== true) throw new Error(t('terminalChat.failed'));
      if (display) onMessageState?.({ ...display, timestamp: result.data.submittedAt ?? timestamp, state: queued ? 'failed' : 'delivered' });
      if (!directCardReply) {
        if (readDraftText(sessionId) === originalDraft) writeDraftText(sessionId, '');
        attachments.clear(attachmentIds, generated?.key);
      }
      if (submittingVisit && activeVisit.current === submittingVisit) {
        setReceipt({ scope, kind: queued ? 'queued' : followUp === 'steer' ? 'steered' : 'sent' });
      }
      if (queued) refresh();
      else markSubmitted();
      clearTerminalSubmissionRequest(sessionId, request.id);
      requestsRef.current.delete(scope);
      if (!queued) onSent();
      return true;
    } catch (cause) {
      retryRef.current.set(scope, { draft: originalDraft, direct: directCardReply, attachmentIds, followUp });
      if (display) onMessageState?.({ ...display, state: 'failed' });
      const unknown = (Boolean(display) || followUp === 'queue') && (controller.signal.aborted || cause instanceof TypeError || cause instanceof SyntaxError
        || (cause instanceof ApiRequestError && cause.code === 'TERMINAL_DELIVERY_UNCONFIRMED'));
      const code = cause instanceof ApiRequestError ? cause.code : undefined;
      setError(code === 'CODEX_FOLDER_TRUST_REQUIRED' ? t('terminalPicker.folderTrustRequired')
        : code === 'TERMINAL_TURN_CHANGED' ? t('terminalChat.turnChanged')
        : code === 'CODEX_THREAD_OCCUPIED' ? t('terminalChat.threadOccupied')
        : unknown ? t('terminalChat.unconfirmedDelivery') : cause instanceof Error ? cause.message : t('terminalChat.failed'));
      return false;
    } finally {
      window.clearTimeout(timeout);
      sendingRef.current.delete(scope);
      setDelivery((previous) => ({ ...previous, [scope]: { sending: false, error: previous[scope]?.error ?? '' } }));
    }
  }, [enabled, sessionId, scope, attachments, checkBeforeSend, canFollowUp, activity.clockOffsetMs, onMessageState, markSubmitted, refresh, onSent, t, setError, visualLocale]);

  const canOpenPicker = enabled && Boolean(sessionId) && !sending && !accountSwitching
    && !['awaiting', 'running', 'action_required', 'offline', 'stopped'].includes(activity.state)
    && (activity.state !== 'unconfirmed' || provider === 'codex');

  async function loadCodexModels() {
    if (!sessionId) return;
    catalogRequest.current?.abort();
    const controller = new AbortController();
    catalogRequest.current = controller;
    setCatalog({ scope, options: [], loading: true, unavailable: false });
    try {
      const response = await api.listTerminalModels(sessionId, { signal: controller.signal });
      const { data } = await readApiJson<{ data: { models: ProviderModelOption[] } }>(response);
      if (!Array.isArray(data?.models)) throw new Error('Invalid Codex model catalog');
      if (!controller.signal.aborted) setCatalog({ scope, options: data.models, loading: false, unavailable: false });
    } catch {
      if (!controller.signal.aborted) setCatalog({ scope, options: [], loading: false, unavailable: true });
    }
  }

  async function selectCodexModel(model: string, effort?: string) {
    if (!canOpenPicker || !sessionId || sendingRef.current.has(scope)) return;
    sendingRef.current.add(scope);
    setDelivery((previous) => ({ ...previous, [scope]: { sending: true, error: '' } }));
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await api.setTerminalModel(sessionId, model, effort, { signal: controller.signal });
      const result = await readApiJson<{ data: { model: string; effort?: string; observedAt?: number } }>(response);
      if (result.data?.model !== model || (effort && result.data.effort !== effort)) {
        throw new Error('Codex did not confirm the selected model and effort');
      }
      setConfirmedModels((previous) => ({ ...previous, [scope]: result.data }));
    } catch (cause) {
      const code = cause instanceof ApiRequestError ? cause.code : null;
      setError(t(code === 'CODEX_FOLDER_TRUST_REQUIRED' ? 'terminalPicker.folderTrustRequired'
        : code === 'TERMINAL_MODEL_NOT_READY' ? 'terminalPicker.modelNotReady'
        : code === 'TERMINAL_MODEL_UNAVAILABLE' ? 'terminalPicker.modelUnavailable'
        : code === 'TERMINAL_EFFORT_UNAVAILABLE' ? 'terminalPicker.effortUnavailable' : 'terminalPicker.modelUnconfirmed'));
    } finally {
      window.clearTimeout(timeout);
      sendingRef.current.delete(scope);
      setDelivery((previous) => ({ ...previous, [scope]: { sending: false, error: previous[scope]?.error ?? '' } }));
    }
  }

  async function openPicker(command: '/model' | '/effort') {
    if (!canOpenPicker || !sessionId || !onOpenTerminal || sendingRef.current.has(scope)) return;
    sendingRef.current.add(scope);
    setDelivery((previous) => ({ ...previous, [scope]: { sending: true, error: '' } }));
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await api.terminalMessage(sessionId, command, createUuid(), { signal: controller.signal });
      const result = await readApiJson<{ data: { delivered: boolean } }>(response);
      if (result.data?.delivered !== true) throw new Error('Picker command delivery was not confirmed');
      if (activeVisit.current?.scope === scope) onOpenTerminal();
    } catch {
      setError(t('terminalPicker.failed'));
    } finally {
      window.clearTimeout(timeout);
      sendingRef.current.delete(scope);
      setDelivery((previous) => ({ ...previous, [scope]: { sending: false, error: previous[scope]?.error ?? '' } }));
    }
  }

  const attachmentContent = attachments.entries.map((entry) => (
    <ComposerAttachment
      key={entry.id}
      file={entry.file}
      name={entry.uploaded?.name ?? entry.file?.name}
      disabled={sending}
      onRemove={() => { if (!sendingRef.current.has(scope)) attachments.remove(entry.id); }}
      onReplace={(replacement) => {
        if (sendingRef.current.has(scope)) return;
        attachments.replace(entry.id, replacement);
        setError('');
      }}
    />
  ));
  const stopTurn = async () => {
    if (!sessionId || !canStop) return;
    try {
      const response = await api.interruptTerminalTurn(sessionId);
      if (!response.ok) throw new Error('Interrupt failed');
    } catch {
      setDelivery((previous) => ({
        ...previous,
        [scope]: { sending: previous[scope]?.sending ?? false, error: t('input.stopFailed', { defaultValue: 'Could not stop the current reply.' }) },
      }));
    }
  };

  const confirmed = confirmedModels[scope];
  const observed = activity.modelSelection;
  const selection = observed && (!confirmed || observed.observedAt >= (confirmed.observedAt ?? 0)) ? observed : confirmed;

  const pendingRetry = retryRef.current.get(scope);
  const currentAttachmentIds = attachments.entries.map(({ id }) => id);
  const retry = pendingRetry && (pendingRetry.direct ||
    JSON.stringify(pendingRetry.attachmentIds) === JSON.stringify(currentAttachmentIds)) ? pendingRetry : undefined;

  function handleCommand(command: string): boolean {
    if (provider !== 'codex' || !enabled || !isActive) return false;
    if (command === '/status') {
      refresh();
      setStatusRequest({ scope });
      return true;
    }
    if (command === '/model') {
      if (canOpenPicker) setModelRequest(previous => ({ scope, sequence: (previous?.sequence ?? 0) + 1 }));
      else setError(t('terminalPicker.modelNotReady'));
      return true;
    }
    return false;
  }

  const { used, total } = tokenBudget ?? {};
  const contextUsage = typeof used === 'number' && typeof total === 'number'
    && Number.isFinite(used) && Number.isFinite(total) && used >= 0 && total >= used && total > 0
    ? new Intl.NumberFormat(visualLocale, { style: 'percent', maximumFractionDigits: 1 }).format(used / total)
    : null;

  const composerProps: Partial<ComponentProps<typeof ChatComposer>> = {
    activity: null, isLoading: canStop, onAbortSession: stopTurn, canQueueWhileRunning: false, terminalBusy: canStop, pendingPermissionRequests: [],
    queuedDraft: null, isEditingSentMessage: false, scheduledMessages: [], showCommands: provider === 'codex',
    submissionPending: sending || accountSwitching,
    onSteer: canFollowUp ? text => void submit(text, false, 'steer') : undefined,
    queueContent: isActive && enabled && provider === 'codex'
      ? <TerminalQueue key={scope} sessionId={scope} items={activity.queue ?? []} startedAt={activity.startedAt}
          canSteer={canFollowUp} disabled={sending || accountSwitching} refresh={refresh}
          onSteered={() => { markSubmitted(); onSent(); }} /> : undefined,
    onDraftEdit: () => { if (error) { retryRef.current.delete(scope); setError(''); } },
    activityContent: <TerminalReplyStatus key={scope} provider={provider === 'codex' ? undefined : provider} activity={activity} sending={sending} isActive={isActive}
      receipt={receipt?.scope === scope ? t(`terminalChat.receipts.${receipt.kind}`) : undefined}
      statusLabel={provider === 'codex' && !sending && activity.state === 'stopped' ? t('terminalChat.resumeOnSend') : undefined}
      onCheckStatus={refresh} onOpenTerminal={onOpenTerminal} onStop={stopTurn} />,
    attachedFiles: [], hasPendingAttachments: attachments.entries.length > 0, attachmentContent,
    getRootProps: getRootProps as (...args: unknown[]) => Record<string, unknown>,
    getInputProps: getInputProps as (...args: unknown[]) => Record<string, unknown>,
    isDragActive, openAttachmentPicker: open,
    onTextareaPaste: (event) => {
      const files = Array.from(event.clipboardData.files);
      if (files.length) { event.preventDefault(); addFiles(files); }
    },
    runtimeActions: <>{provider === 'codex' && (
      <ComposerModelMenu key={scope} showOpenAiIcon openRequest={modelRequest?.scope === scope ? modelRequest.sequence : undefined} disabled={!canOpenPicker} effort={selection?.effort ?? ''}
        effortOptions={[]} onSelectEffort={() => {}} model={selection?.model ?? ''}
        modelOptions={catalog?.scope === scope ? catalog.options : []} modelsLoading={catalog?.scope === scope && catalog.loading}
        modelListUnavailable={catalog?.scope === scope && catalog.unavailable} onOpen={() => void loadCodexModels()}
        onSelectModelWithEffort={(model, effort) => void selectCodexModel(model, effort)} />
    )}{onOpenTerminal && provider === 'claude' && (
      <ComposerModelTrigger disabled={!canOpenPicker} onClick={() => void openPicker('/model')}
        aria-label={t('terminalPicker.model')} title={t('terminalPicker.modelInTerminal')}>
        <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t('composer.model', { defaultValue: 'Model' })}</span>
      </ComposerModelTrigger>
    )}</>,
    runtimeMoreActions: onOpenTerminal && provider === 'claude' ? (
      <PromptInputButton disabled={!canOpenPicker} onClick={() => void openPicker('/effort')}
        aria-label={t('terminalPicker.effort')} tooltip={{ content: t('terminalPicker.effort') }}>
        <Brain aria-hidden />
      </PromptInputButton>
    ) : undefined,
    terminalAction: onOpenTerminal && (
      <PromptInputButton onClick={onOpenTerminal} aria-label={t('openTerminal')} tooltip={{ content: t('openTerminal') }}>
        <Terminal aria-hidden />
      </PromptInputButton>
    ),
    feedbackContent: <>
      {statusOpen && <ComposerDialog open onOpenChange={open => { if (!open) setStatusRequest(undefined); }} title={t('terminalChat.sessionStatus')}>
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-3"><dt>{t('terminalChat.currentStatus')}</dt><dd>{t(`terminalChat.states.${activity.state}`)}</dd></div>
          {workspaceLabel && <div className="flex justify-between gap-3"><dt>{t('terminalChat.workspace')}</dt><dd className="min-w-0 truncate">{workspaceLabel}</dd></div>}
          {contextUsage && <div className="flex justify-between gap-3"><dt>{t('terminalChat.contextUsed')}</dt><dd>{contextUsage}</dd></div>}
          {selection?.model && <div className="flex justify-between gap-3"><dt>{t('composer.model')}</dt>
            <dd>{selection.model}{selection.effort ? ` · ${t(`composer.efforts.${selection.effort}`, { defaultValue: selection.effort })}` : ''}</dd></div>}
          {statusRequest.windows?.filter(window => window.durationMinutes !== null).map(window => <div key={window.durationMinutes} className="flex justify-between gap-3">
            <dt>{t('terminalChat.quotaWindow', { hours: (window.durationMinutes ?? 0) / 60 })}</dt>
            <dd>{new Intl.NumberFormat(visualLocale, { style: 'percent', maximumFractionDigits: 1 }).format(window.remainingPercent / 100)}</dd>
          </div>)}
        </dl>
        {!statusRequest.windows?.length && <p className="text-xs text-muted-foreground">
          {t(statusRequest.windows ? 'terminalChat.quotaUnavailable' : 'terminalChat.quotaLoading')}
        </p>}
      </ComposerDialog>}
      {error && <div className="terminal-delivery-error mx-auto mt-1 flex max-w-[54.25rem] flex-wrap items-center gap-2 text-xs text-destructive">
      <span role="alert">{error}</span>
      {onOpenTerminal && error === t('terminalPicker.folderTrustRequired') && <button type="button"
        className="rounded border border-current px-2 py-1" onClick={onOpenTerminal}>{t('openTerminal')}</button>}
      {retry && <button type="button" disabled={sending || accountSwitching}
        onMouseDown={event => { if (event.button === 0 && document.activeElement instanceof HTMLTextAreaElement) event.preventDefault(); }}
        className="rounded border border-current px-2 py-1 disabled:opacity-50"
        onClick={() => void submit(retry.draft, retry.direct, retry.followUp)}>{t('terminalChat.retry', { defaultValue: 'Retry' })}</button>}
      </div>}
    </>,
  };
  function setAccountReconnectPending(switching: boolean) {
    if (switching) sendingRef.current.add(scope);
    else sendingRef.current.delete(scope);
    setSwitchingAccount(current => switching ? scope : current === scope ? null : current);
  }

  return { submit, handleCommand, composerProps, accountSwitching, accountBusy: canStop || sending, setAccountReconnectPending };
}
