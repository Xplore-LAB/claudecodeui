import { useTranslation as useUiTranslation } from 'react-i18next';
import { memo, useState } from 'react';
import { Brain, MessageSquareText } from 'lucide-react';

import type { DiffLine, Project, SubagentActivity } from '@/shared/types';
import { cn } from '@/shared/utils';
import { ToolRenderer } from '@/modules/chat/tools/ToolRenderer';
import { ToolErrorDisplay } from '@/modules/chat/tools/ToolErrorDisplay';
import { shouldHideToolResult } from '@/modules/chat/tools/configs/toolConfigs';
import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';

type SubagentTimelineProps = {
  activity: SubagentActivity[];
  /** Total entries the agent recorded, which exceeds `activity` when a long run was truncated for transport. */
  activityCount?: number;
  onFileOpen?: (filePath: string, diffInfo?: unknown) => void;
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  selectedProject?: Project | null;
};

/**
 * How many timeline entries are drawn before the "show more" step. A single
 * entry can expand into a diff viewer, so an agent with a long run would
 * otherwise mount hundreds of tool renderers the moment it is opened.
 */
const INITIALLY_RENDERED_ACTIVITIES = 25;

/** One prose or reasoning entry from the agent's own narration. */
const SubagentNote = memo(({ activity, placeholder }: { activity: SubagentActivity; placeholder?: string }) => {
  const isThinking = activity.kind === 'thinking';
  const Icon = isThinking ? Brain : MessageSquareText;

  return (
    <div className="flex gap-2 py-1">
      <Icon className={cn('mt-0.5 h-3 w-3 flex-shrink-0', isThinking ? 'text-muted-foreground/50' : 'text-muted-foreground/70')} />
      <div
        className={cn(
          'min-w-0 flex-1 whitespace-pre-wrap break-words text-xs leading-relaxed',
          isThinking ? 'italic text-muted-foreground/70' : 'text-muted-foreground',
        )}
      >
        {activity.content || placeholder}
      </div>
    </div>
  );
});
SubagentNote.displayName = 'SubagentNote';

/**
 * Rendered by SubagentPanel and WorkflowPanel for an agent's recorded
 * timeline — tool calls through the same router the main thread uses, prose
 * and reasoning as notes — with a "show more" step for long runs and a note
 * for the entries the backend left out of a truncated one.
 *
 * Only mount it while its panel is open: a run of a hundred tools is a
 * hundred tool renderers.
 */
export const SubagentTimeline = memo(({ activity, activityCount, onFileOpen, createDiff, selectedProject }: SubagentTimelineProps) => {
  const { t: tUi } = useUiTranslation('common');
  const { t } = useUiTranslation('chat');

  const isExporting = useIsExportingTranscript();
  // Raised by the "show more" step so a long run can be inspected in full
  // without paying for it up front.
  const [renderLimit, setRenderLimit] = useState(INITIALLY_RENDERED_ACTIVITIES);
  const effectiveRenderLimit = isExporting ? Number.POSITIVE_INFINITY : renderLimit;

  // The backend truncates very long timelines for transport; say so rather
  // than implying the agent stopped where the list does.
  const untransmittedCount = Math.max(0, (activityCount ?? activity.length) - activity.length);
  const visibleEntries = activity.slice(0, effectiveRenderLimit);
  const hiddenCount = activity.length - visibleEntries.length;

  return (
    <>
      {visibleEntries.length > 0 && (
        <ol role="list" className="space-y-1 border-l border-border/70 pl-2">
          {visibleEntries.map((entry, index) => {
            const toolName = entry.toolName || 'UnknownTool';
            const result = entry.toolResult;
            const showResult = result?.content && toolName !== 'Bash' && !shouldHideToolResult(toolName, result);
            const time = entry.timestamp ? new Date(entry.timestamp) : undefined;

            return (
              <li key={`${entry.toolId ?? entry.timestamp ?? entry.kind}-${index}`} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  {entry.kind === 'tool' ? (
                    <>
                      <ToolRenderer
                        toolName={toolName}
                        toolInput={entry.toolInput}
                        toolResult={result}
                        toolId={entry.toolId}
                        mode="input"
                        onFileOpen={onFileOpen}
                        createDiff={createDiff}
                        selectedProject={selectedProject}
                      />
                      {showResult && (
                        result.isError ? (
                          <ToolErrorDisplay content={String(result.content)} label={t('messageTypes.error', 'Error')} />
                        ) : (
                          <ToolRenderer toolName={toolName} toolInput={entry.toolInput} toolResult={result} mode="result" />
                        )
                      )}
                    </>
                  ) : (
                    <SubagentNote
                      activity={entry}
                      placeholder={entry.kind === 'update' ? t('subagent.progressReceived', 'Progress update received') : undefined}
                    />
                  )}
                </div>
                {time && Number.isFinite(time.getTime()) && (
                  <time dateTime={entry.timestamp} className="shrink-0 pt-1 text-[10px] tabular-nums text-muted-foreground">
                    {time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                  </time>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setRenderLimit((previous) => previous + INITIALLY_RENDERED_ACTIVITIES * 4)}
          className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >{tUi('interfaceText.show_d97d1', { defaultValue: "Show" })}{' '}{hiddenCount}{' '}{tUi('interfaceText.more_e7c95', { defaultValue: "more" })}{' '}{hiddenCount === 1 ? 'step' : 'steps'}
        </button>
      )}

      {untransmittedCount > 0 && hiddenCount === 0 && (
        <div className="text-[11px] text-muted-foreground/60">
          {untransmittedCount}{' '}{tUi('interfaceText.earlier_f12e9', { defaultValue: "earlier" })}{' '}{untransmittedCount === 1 ? tUi('interfaceText.stepIs_b9225', { defaultValue: "step is" }) : tUi('interfaceText.stepsAre_b88b9', { defaultValue: "steps are" })}{' '}{tUi('interfaceText.notIncluded_76fe3', { defaultValue: "not included" })}</div>
      )}
    </>
  );
});
SubagentTimeline.displayName = 'SubagentTimeline';
