import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getShellAction, getShellOutcome } from '@/modules/chat/tools/configs/toolConfigs';
import { ChevronRight } from 'lucide-react';

import type { ChatMessage, ClaudePermissionSuggestion, PermissionGrantResult, LLMProvider,DiffLine,DiffStats,Project,ToolGroupItem,ToolStatus } from '@/shared/types';
import { getToolConfig } from '@/modules/chat/tools';
import { usePermission } from '@/modules/chat/context/PermissionContext';
import { ToolStatusBadge } from '@/modules/chat/tools/ToolStatusBadge';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { DiffStatsBadge } from '@/modules/chat/tools/DiffStatsBadge';
import { parseToolPayload, summarizeDiff } from '@/modules/chat/utils/messageTransforms';

type ToolGroupContainerProps = {
  group: ToolGroupItem;
  prevMessage: ChatMessage | null;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  getMessageKey: (message: ChatMessage) => string;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  onShowSettings?: () => void;
  onGrantToolPermission?: (suggestion: ClaudePermissionSuggestion) => PermissionGrantResult | null | undefined;
  showRawParameters?: boolean;
  showThinking?: boolean;
  selectedProject?: Project | null;
  provider: LLMProvider | string;
  agentId?: string;
  agentLabel?: string;
};

/**
 * Totals the lines a run of file edits added and removed.
 *
 * A collapsed group hides every individual diff behind `x4`, so without this
 * the one thing the row could usefully say about a batch of edits — how big it
 * is — is the one thing it did not. Returns null for groups of tools that do
 * not render a diff at all.
 */
function useGroupDiffStats(
  toolName: string,
  messages: ChatMessage[],
  createDiff: (oldStr: string, newStr: string) => DiffLine[],
): DiffStats | null {
  return useMemo(() => {
    const config = getToolConfig(toolName).input;
    if (config.contentType !== 'diff' || !config.getContentProps) {
      return null;
    }

    let added = 0;
    let removed = 0;
    let counted = 0;

    for (const message of messages) {
      const contentProps = config.getContentProps(parseToolPayload(message.toolInput) ?? {});
      if (typeof contentProps?.oldContent !== 'string' || typeof contentProps?.newContent !== 'string') {
        continue;
      }

      const stats = summarizeDiff(createDiff(contentProps.oldContent, contentProps.newContent));
      added += stats.added;
      removed += stats.removed;
      counted += 1;
    }

    return counted > 0 ? { added, removed } : null;
  }, [createDiff, messages, toolName]);
}

function getToolGroupIcon(icon: string | undefined, toolName: string): string {
  if (icon === 'terminal') {
    return '$';
  }

  return icon || toolName.slice(0, 1).toUpperCase();
}

function getToolStatus(message: ChatMessage): ToolStatus {
  if (message.toolStatus === 'denied') return 'denied';
  if (message.toolStatus === 'failed' || message.toolStatus === 'error' || message.toolResult?.isError) return 'error';
  if (message.toolStatus === 'in_progress' || message.toolStatus === 'running') return 'running';
  if (message.toolResult || message.toolStatus === 'completed') return 'completed';
  return 'running';
}

/**
 * Rendered by chat's ChatMessagesPane to collapse a run of consecutive tool
 * calls into a single expandable group in the transcript.
 */
function ToolGroupContainer({
  group,
  prevMessage,
  createDiff,
  getMessageKey,
  onFileOpen,
  onShowSettings,
  onGrantToolPermission,
  showRawParameters,
  showThinking,
  selectedProject,
  provider,
  agentId,
  agentLabel,
}: ToolGroupContainerProps) {
  const isExporting = useIsExportingTranscript();
  // Collapsed on screen, always open in an export: the whole point of the
  // group row is to hide detail the reader can ask for, and an exported file
  // has no way to ask.
  const [isExpanded, setIsExpanded] = useState(false);
  const showChildren = isExpanded || isExporting;
  const config = getToolConfig(group.toolName).input;
  const { t } = useTranslation('chat');
  const isShell = group.toolName === 'Bash' || group.toolName === 'PowerShell';
  const isScript = group.toolName === 'exec';
  const label = isShell || isScript
    ? t(`toolActivity.${isShell ? 'terminal' : 'script'}`, { defaultValue: config.label || group.toolName })
    : config.label || group.toolName;
  const borderClass = config.colorScheme?.border || 'border-border';
  const iconClass = config.colorScheme?.icon || 'text-muted-foreground';
  const icon = getToolGroupIcon(config.icon, group.toolName);
  const permission = usePermission();
  const statuses = useMemo(() => group.messages.map(getToolStatus), [group.messages]);
  const failed = statuses.filter(status => status === 'error').length;
  const denied = statuses.filter(status => status === 'denied').length;
  const pendingIds = new Set(permission?.pendingPermissionRequests.map(request => request.requestId));
  const pending = group.messages.some(message =>
    (message.toolCallId && pendingIds.has(message.toolCallId)) || (message.toolId && pendingIds.has(message.toolId)));
  const status = failed ? 'error' : denied ? 'denied' : statuses.includes('running') ? 'running' : 'completed';
  const outcomes = useMemo(() => {
    if (!isShell) return [];
    const labels = new Set<string>();
    group.messages.forEach((message, index) => {
      const output = message.toolResult?.content;
      if (typeof output !== 'string') return;
      const outcome = getShellOutcome(output, statuses[index] === 'completed');
      if (outcome) labels.add(t(`toolActivity.${outcome.key}`, {
        count: 'count' in outcome ? outcome.count : undefined,
        defaultValue: 'count' in outcome ? `${outcome.count} tests passed` : 'Build succeeded',
      }));
    });
    return [...labels];
  }, [group.messages, isShell, statuses, t]);

  const preview = useMemo(() => {
    if (!t('toolActivity.command', { defaultValue: '' })) return group.preview;
    if (isScript) return t('toolActivity.runScript');
    if (!isShell) return group.preview;

    const actions = new Set(group.messages.map((message) => {
      const input = parseToolPayload(message.toolInput);
      const command = typeof input === 'object' && input !== null && 'command' in input
        ? input.command
        : input;
      return getShellAction(typeof command === 'string' ? command : '');
    }));
    const known = [...actions].filter(action => action !== 'command');
    if (!known.length) return t('toolActivity.command');
    return known.slice(0, 3).map(action => t(`toolActivity.${action}`, { defaultValue: t('toolActivity.command') })).join(' / ');
  }, [group, isScript, isShell, t]);
  const groupDiffStats = useGroupDiffStats(group.toolName, group.messages, createDiff);

  // Keys only have to be unique among this group's own rows, so repeats of the
  // same key are disambiguated here by occurrence.
  const messageKeys = useMemo(() => {
    const occurrences = new Map<string, number>();
    return group.messages.map((message) => {
      const key = getMessageKey(message);
      const seen = occurrences.get(key) ?? 0;
      occurrences.set(key, seen + 1);
      return seen === 0 ? key : `${key}__${seen}`;
    });
  }, [group.messages, getMessageKey]);

  return (
    <div className="chat-message tool px-3 sm:px-0" data-message-timestamp={group.timestamp || undefined}>
      <button
        type="button"
        className={`group flex w-full flex-wrap items-center gap-x-2 gap-y-1 border-l-2 ${borderClass} rounded-r-md bg-muted/25 px-3 py-2 text-left transition-colors hover:bg-muted/40 dark:bg-muted/10 dark:hover:bg-muted/20`}
        onClick={() => setIsExpanded((current) => !current)}
        aria-expanded={isExpanded}
      >
        <ChevronRight
          className={`h-3.5 w-3.5 flex-shrink-0 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`}
          aria-hidden
        />
        <span className={`${iconClass} flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-background/80 text-xs font-medium`}>
          {icon}
        </span>
        <span className="min-w-0 flex-shrink-0 text-xs font-medium text-foreground">{label}</span>
        <span className="flex-shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          x{group.messages.length}
        </span>
        <ToolStatusBadge status={status} className="flex-shrink-0" />
        {failed > 0 && <span className="shrink-0 text-xs text-destructive">
          {t('toolActivity.failedCount', { count: failed, defaultValue: `${failed} failed` })}
        </span>}
        {pending && <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-300">
          {t('toolActivity.awaitingApproval', { defaultValue: 'Awaiting approval' })}
        </span>}
        {(outcomes.length > 0 || preview) && (
          <>
            <span className="text-[10px] text-muted-foreground/40">/</span>
            <span className="min-w-0 max-w-full break-words text-xs text-muted-foreground">{outcomes.length ? outcomes.join(' · ') : preview}</span>
          </>
        )}
        {groupDiffStats && <DiffStatsBadge stats={groupDiffStats} className="ml-auto pl-2" />}
      </button>

      {showChildren && (
        <div className="mt-2 space-y-3 sm:space-y-4">
          {(failed + denied > 0) && (
            <div className="flex flex-wrap gap-2 px-2">
              {statuses.map((entry, index) => (entry === 'error' || entry === 'denied') && (
                <button key={messageKeys[index]} type="button" className="min-h-8 rounded border px-2 text-xs text-destructive"
                  onClick={event => {
                    const target = event.currentTarget.parentElement?.parentElement?.querySelector<HTMLElement>(`[data-trajectory-step="${index}"]`);
                    target?.scrollIntoView?.({ block: 'nearest' });
                    target?.focus({ preventScroll: true });
                  }}>
                  {t('toolActivity.openIssue', { step: index + 1, defaultValue: `View issue in step ${index + 1}` })}
                </button>
              ))}
            </div>
          )}
          {group.messages.map((message, index) => (
            <div key={messageKeys[index]} data-trajectory-step={index} tabIndex={-1}>
              <MessageComponent
                message={message}
                prevMessage={index > 0 ? group.messages[index - 1] : prevMessage}
                createDiff={createDiff}
                onFileOpen={onFileOpen}
                onShowSettings={onShowSettings}
                onGrantToolPermission={onGrantToolPermission}
                showRawParameters={showRawParameters}
                showThinking={showThinking}
                selectedProject={selectedProject}
                provider={provider}
                agentId={agentId}
                agentLabel={agentLabel}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Memoized for the transcript re-renders that are not message changes — the
 * pane re-renders when isProcessing or the activity indicator flips, and on
 * every 100ms stream tick, and the group is unchanged then.
 *
 * Bailing out depends on two identities the pane keeps stable on its side:
 * `group`, which groupConsecutiveTools reuses while the run's rows are
 * unchanged, and `getMessageKey`, a module-level function. Adding a prop
 * rebuilt per render here would cost every group on screen a render per tick.
 */
export default memo(ToolGroupContainer);
