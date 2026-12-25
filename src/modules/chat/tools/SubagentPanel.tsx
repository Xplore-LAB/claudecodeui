import { useTranslation as useUiTranslation } from 'react-i18next';
import { memo, useId, useMemo, useState } from 'react';
import { Bot, ChevronRight, CircleAlert, CircleCheck, CircleDashed } from 'lucide-react';

import type { DiffLine, LiveTaskStatus, Project, SubagentActivity, SubagentInfo, ToolResult } from '@/shared/types';
import { cn } from '@/shared/utils';
import { SubagentTimeline } from '@/modules/chat/tools/SubagentTimeline';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { MarkdownContent } from '@/modules/chat/tools/ContentRenderers/MarkdownContent';
import { formatToolDisplayName } from '@/modules/chat/tools/configs/toolConfigs';
import { resolveBackgroundTaskStatus } from '@/modules/chat/utils/backgroundTasks';

type SubagentPanelProps = {
  /** Raw tool input of the call that spawned the agent, used for the prompt. */
  toolInput: unknown;
  toolResult?: ToolResult | null;
  subagent?: SubagentInfo;
  /** The latest live word on a background agent, from the run's task events. */
  taskStatus?: LiveTaskStatus;
  activity?: SubagentActivity[];
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
};

function parseToolInput(toolInput: unknown): Record<string, unknown> {
  if (typeof toolInput !== 'string') {
    return (toolInput as Record<string, unknown>) || {};
  }
  try {
    return JSON.parse(toolInput) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Unwraps the block-array shape agent results sometimes arrive in
 * (`[{ type: 'text', text }]`) so the answer renders as markdown rather than
 * as JSON.
 */
function readResultText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .filter((part) => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text')
      .map((part) => String((part as { text?: string }).text ?? ''))
      .join('\n\n');
  }

  const text = typeof content === 'string' ? content : content == null ? '' : JSON.stringify(content);
  const trimmed = text.trim();
  if (trimmed.startsWith('[')) {
    try {
      return readResultText(JSON.parse(trimmed));
    } catch {
      return text;
    }
  }
  return text;
}

const STATUS_STYLES: Record<SubagentInfo['status'], string> = {
  running: 'text-purple-600 dark:text-purple-300',
  completed: 'text-emerald-700 dark:text-emerald-400',
  failed: 'text-red-600 dark:text-red-400',
  stopped: 'text-muted-foreground/70',
};

/**
 * Rendered by chat's MessageComponent for any tool call that spawned a
 * subagent — Claude's `Agent`/`Task` and Codex's `spawn_agent` both normalize
 * to the same shape, so both render through this one panel.
 *
 * The timeline is mounted only while the panel is open. The shared Collapsible
 * keeps its children mounted when closed, which for an agent that ran a
 * hundred tools would mean a hundred tool renderers on a collapsed row.
 */
export const SubagentPanel = memo(({
  toolInput,
  toolResult,
  subagent,
  taskStatus,
  activity,
  onFileOpen,
  createDiff,
  selectedProject,
}: SubagentPanelProps) => {
  const { t: tUi } = useUiTranslation('common');
  const { t } = useUiTranslation('chat');
  const detailsId = useId();

  // Collapsed by default: an agent is a summary of work, and its detail is
  // only wanted on demand.
  const isExporting = useIsExportingTranscript();
  const [isOpen, setIsOpen] = useState(false);
  const showTimeline = isOpen || isExporting;

  const parsedInput = useMemo(() => parseToolInput(toolInput), [toolInput]);
  const resultText = useMemo(() => readResultText(toolResult?.content), [toolResult?.content]);

  const entries = activity ?? [];
  // A background agent's tool result is only its launch acknowledgement — the
  // real answer arrives later as a task notification — so its arrival says
  // nothing about whether the agent finished. Treating it as an outcome marked
  // every background agent `completed` a second after it launched, which is
  // where the spinner went. Until the server reports one on `subagent` or the
  // live stream's task events say otherwise, an async launch is still
  // outstanding.
  const isAsyncAgentLaunch = Boolean(
    (toolResult?.toolUseResult as { isAsync?: boolean } | undefined)?.isAsync,
  );
  const status = resolveBackgroundTaskStatus(subagent?.status, taskStatus?.status)
    ?? (toolResult && !isAsyncAgentLaunch ? 'completed' : 'running');
  const activityCount = Math.max(entries.length, subagent?.activityCount ?? 0);
  const latestActivity = [...entries].reverse().find((entry) => entry.kind === 'tool' || entry.kind === 'update'
    || (entry.kind === 'text' && entry.content?.trim()));
  const latestToolName = latestActivity?.toolName;
  const latestToolLabel = latestToolName === 'exec'
    ? t('toolActivity.runScript', 'Run script')
    : latestToolName && formatToolDisplayName(latestToolName);
  const latestContent = latestActivity?.content?.trim() || (latestActivity?.kind === 'update'
    ? t('subagent.progressReceived', 'Progress update received')
    : latestToolLabel);
  const agentType = subagent?.type ?? String(parsedInput.subagent_type ?? '');
  const description = subagent?.description ?? String(parsedInput.description ?? '');
  const title = description || subagent?.name || agentType || t('subagent.agent', 'Agent');
  const nickname = subagent?.name && subagent.name.replace(/_/g, ' ').toLowerCase() !== title.toLowerCase()
    && subagent.name !== agentType ? subagent.name : '';
  const prompt = String(parsedInput.prompt ?? '');

  return (
    <div className="my-1 overflow-hidden rounded-md border border-l-2 border-border/60 border-l-purple-500 bg-muted/15 dark:border-l-purple-400">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={showTimeline ? detailsId : undefined}
        onClick={() => setIsOpen((previous) => !previous)}
        className="group w-full select-none px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-3"
      >
        <span className="flex items-center gap-1.5">
          <ChevronRight className={cn('h-3 w-3 shrink-0 transition-transform duration-150', isOpen && 'rotate-90')} />
          <Bot className="h-4 w-4 shrink-0 text-purple-600 dark:text-purple-400" />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={title}>{title}</span>
          <span className={cn('flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px]', STATUS_STYLES[status])}>
            {status === 'running' ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-purple-500 motion-safe:animate-pulse dark:bg-purple-400" />
                {tUi('interfaceText.running_3c49d', 'running')}
              </>
            ) : status === 'failed' ? (
              <><CircleAlert className="h-3 w-3" />{tUi('interfaceText.failed_5f5f8', 'failed')}</>
            ) : status === 'stopped' ? (
              <span title={tUi('interfaceText.theRunEndedBeforeThisAgentReportedBack_053d7', 'The run ended before this agent reported back')} className="flex items-center gap-1">
                <CircleDashed className="h-3 w-3" />{tUi('interfaceText.noResult_880d6', 'no result')}
              </span>
            ) : (
              <><CircleCheck className="h-3 w-3" />{t('subagent.completed', 'done')}</>
            )}
          </span>
        </span>
        {activityCount > 0 && (
          <span className="mt-1 flex items-center gap-2 pl-10 text-[11px] leading-5">
            <span className="shrink-0 tabular-nums">{t('subagent.activityCount', { count: activityCount, defaultValue: '{{count}} events', defaultValue_one: '{{count}} event' })}</span>
            {!showTimeline && latestContent && (
              <span className="min-w-0 truncate border-l border-border pl-2" title={latestContent}>{latestContent}</span>
            )}
          </span>
        )}
      </button>

      {showTimeline && (
        <div id={detailsId} className="space-y-3 border-t border-border/60 p-2.5 sm:p-3">
          {((agentType && agentType !== title) || nickname || subagent?.model) && (
            <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              {agentType && agentType !== title && <span>{agentType}</span>}
              {nickname && <span>{nickname}</span>}
              {subagent?.model && <span>{subagent.model}</span>}
            </div>
          )}

          {prompt && (
            <div className="rounded border border-border/40 bg-muted/40 p-2 text-xs text-muted-foreground">
              <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground/60">{tUi('interfaceText.task_7bb0d', { defaultValue: "Task" })}</div>
              <div className="line-clamp-6 whitespace-pre-wrap break-words">{prompt}</div>
            </div>
          )}

          {activityCount > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">{t('subagent.timeline', 'Activity')}</div>
              <SubagentTimeline
                activity={entries}
                activityCount={subagent?.activityCount}
                onFileOpen={onFileOpen}
                createDiff={createDiff}
                selectedProject={selectedProject}
              />
            </div>
          )}

          {resultText && (
            <div className="rounded border border-border/40 bg-muted/30 p-2">
              <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground/60">{tUi('interfaceText.result_5faa5', { defaultValue: "Result" })}</div>
              <MarkdownContent content={resultText} className="prose prose-sm max-w-none dark:prose-invert" />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
SubagentPanel.displayName = 'SubagentPanel';
