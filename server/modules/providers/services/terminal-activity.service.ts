import { open, stat } from 'node:fs/promises';

type TerminalActivity = {
  state: 'unknown' | 'awaiting' | 'unconfirmed' | 'running' | 'action_required' | 'completed' | 'interrupted' | 'failed' | 'stopped';
  startedAt: number | null;
  updatedAt: number | null;
  submittedAt: number | null;
  /** Elapsed time recorded by the provider when the turn settled. */
  durationMs?: number;
  modelSelection?: { model: string; effort?: string; observedAt: number };
};

const MAX_ACTIVITY_TAIL_BYTES = 256 * 1024;
const cache = new Map<string, { signature: string; identity: string; size: number; activity: TerminalActivity }>();

function classifyTail(provider: string, lines: string[]): TerminalActivity {
  const activity: TerminalActivity = { state: 'unknown', startedAt: null, updatedAt: null, submittedAt: null };
  let pendingQuestion: string | null = null;
  for (const line of lines) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!row || typeof row !== 'object') continue;
    const parsedTime = Date.parse(row.timestamp);
    const timestamp = Number.isFinite(parsedTime) ? parsedTime : null;
    const running = (explicitStart = false) => {
      if (explicitStart || (activity.state !== 'running' && activity.state !== 'action_required')) {
        activity.startedAt = explicitStart ? timestamp : null;
        delete activity.durationMs;
      }
      activity.state = 'running';
      activity.updatedAt = timestamp;
    };
    const end = (state: 'completed' | 'interrupted' | 'failed', durationMs?: unknown) => {
      activity.state = state;
      activity.updatedAt = timestamp;
      if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) activity.durationMs = durationMs;
    };
    if (provider === 'codex') {
      const payload = row.payload;
      if (!payload || typeof payload !== 'object') continue;
      if (row.type === 'turn_context' && typeof payload.model === 'string' && payload.model.trim() && timestamp !== null) {
        activity.modelSelection = { model: payload.model, observedAt: timestamp,
          ...(typeof payload.effort === 'string' ? { effort: payload.effort } : {}) };
      }
      if (row.type === 'event_msg') {
        if (payload.type === 'task_started') running(true);
        else if (payload.type === 'task_complete') end(payload.error ? 'failed' : 'completed', payload.duration_ms);
        else if (payload.type === 'turn_aborted') end('interrupted', payload.duration_ms);
        else if (payload.type === 'task_failed') end('failed', payload.duration_ms);
        else if (['approval_request', 'request_user_input'].includes(payload.type)) { activity.state = 'action_required'; activity.updatedAt = timestamp; }
      } else if (row.type === 'response_item' && (
        ['function_call', 'custom_tool_call', 'function_call_output', 'custom_tool_call_output', 'reasoning', 'web_search_call'].includes(payload.type)
        || (payload.type === 'message' && payload.role === 'assistant')
      )) {
        if (payload.type === 'function_call' && payload.name === 'request_user_input') {
          pendingQuestion = typeof payload.call_id === 'string' ? payload.call_id : null;
          activity.state = 'action_required'; activity.updatedAt = timestamp;
        } else if (pendingQuestion && ['function_call_output', 'custom_tool_call_output'].includes(payload.type) && payload.call_id === pendingQuestion) {
          pendingQuestion = null; running();
        } else if (!pendingQuestion) running();
      }
    } else if (provider === 'claude') {
      if (row.type === 'user' && !row.isMeta && !row.isCompactSummary) {
        const results = Array.isArray(row.message?.content) ? row.message.content.filter((item: { type?: string }) => item?.type === 'tool_result') : [];
        const toolResult = results.length > 0;
        if (toolResult && pendingQuestion && !results.some((item: { tool_use_id?: string }) => item.tool_use_id === pendingQuestion)) continue;
        pendingQuestion = null;
        running(!toolResult && activity.state !== 'running');
      }
      else if (row.type === 'assistant') {
        if (row.message?.stop_reason === 'end_turn') end('completed');
        else {
          const question = Array.isArray(row.message?.content) && row.message.content.find((part: { type?: string; name?: string }) => part?.type === 'tool_use' && part.name === 'AskUserQuestion');
          if (question) { pendingQuestion = question.id || 'question'; activity.state = 'action_required'; activity.updatedAt = timestamp; }
          else if (!pendingQuestion) running();
        }
      } else if (row.type === 'system' && row.subtype === 'turn_duration') end('completed', row.durationMs);
      else if (row.type === 'result') end(row.is_error ? 'failed' : 'completed', row.duration_ms);
    }
  }
  return activity;
}

/** Used by sessionsService to read bounded, timestamp-cached CLI lifecycle evidence without loading full conversation history. */
export async function readTerminalActivity(input: {
  provider: string;
  jsonlPath: string | null;
  terminalActive: boolean;
  submittedAt: number | null;
}, now = Date.now()): Promise<TerminalActivity> {
  let activity: TerminalActivity = { state: 'unknown', startedAt: null, updatedAt: null, submittedAt: input.submittedAt };
  if (input.jsonlPath) {
    try {
      const metadata = await stat(input.jsonlPath);
      if (!metadata.isFile()) throw new Error('Not a transcript file');
      const key = `${input.provider}:${input.jsonlPath}`;
      const identity = `${metadata.dev}:${metadata.ino}`;
      const signature = `${metadata.dev}:${metadata.ino}:${metadata.mtimeMs}:${metadata.ctimeMs}:${metadata.size}`;
      const known = cache.get(key);
      if (known?.signature === signature) activity = { ...known.activity };
      else {
        const file = await open(input.jsonlPath, 'r');
        let text;
        const start = Math.max(0, metadata.size - MAX_ACTIVITY_TAIL_BYTES);
        try {
          const buffer = Buffer.alloc(Math.min(metadata.size, MAX_ACTIVITY_TAIL_BYTES));
          const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
          text = buffer.subarray(0, bytesRead).toString('utf8');
        } finally { await file.close(); }
        // A bounded tail may start inside a JSON/UTF-8 record. Discard only
        // that fragment; incomplete trailing writes are ignored by the parser.
        const lines = text.split('\n');
        if (start > 0) lines.shift();
        activity = classifyTail(input.provider, lines);
        // A single large in-flight tool output can fill the entire bounded
        // tail. Keep an already observed start until an end event arrives;
        // never carry it over a replaced or truncated transcript.
        if (activity.state === 'unknown' && known && ['running', 'action_required'].includes(known.activity.state)
          && known.identity === identity && metadata.size >= known.size) activity = { ...known.activity };
        if (!activity.modelSelection && known?.identity === identity && metadata.size >= known.size) {
          activity.modelSelection = known.activity.modelSelection;
        }
        cache.set(key, { signature, identity, size: metadata.size, activity: { ...activity } });
        if (cache.size > 200) cache.delete(cache.keys().next().value!);
      }
    } catch {
      // Missing, replaced, or unreadable records are uncertainty, not success.
    }
  }
  activity.submittedAt = input.submittedAt;
  if (!input.terminalActive) return { ...activity, state: 'stopped' };
  if (activity.state !== 'running' && input.submittedAt !== null && input.submittedAt > (activity.updatedAt ?? 0)) {
    return { ...activity, state: now - input.submittedAt > 30_000 ? 'unconfirmed' : 'awaiting', startedAt: input.submittedAt };
  }
  return activity;
}
