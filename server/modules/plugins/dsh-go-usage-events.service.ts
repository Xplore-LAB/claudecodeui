type Json = Record<string, unknown>;
type Usage = {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
};

export type DshGoUsageEvent = {
  type: 'assistant/message';
  seq: number;
  time: number;
  data: { usage: Usage; message: { source: { model?: string } } };
};

function object(value: unknown): Json | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Json : undefined;
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function event(seq: number, time: number, usage: Usage, model?: string): DshGoUsageEvent {
  return { type: 'assistant/message', seq, time, data: { usage, message: { source: { model } } } };
}

/** CloudCLI's Codex token_count events report cumulative totals. DSH Go's
 * accounting expects the disjoint counts of one call. Keep the native line
 * number as a stable event key even when records have no usage. */
export function codexUsageEvents(lines: Iterable<string>): DshGoUsageEvent[] {
  const result: DshGoUsageEvent[] = [];
  let previous = [0, 0, 0, 0, 0];
  let model: string | undefined;
  let seq = 0;
  for (const line of lines) {
    seq++;
    let row: Json | undefined;
    try { row = object(JSON.parse(line)); } catch { continue; }
    const payload = object(row?.payload);
    if (!payload || !row) continue;
    if (row.type === 'turn_context' && typeof payload.model === 'string') model = payload.model;
    if (row.type !== 'event_msg' || payload.type !== 'token_count') continue;
    const cumulative = object(object(payload.info)?.total_token_usage);
    if (!cumulative) continue;
    const current = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens']
      .map(key => count(cumulative[key]));
    const deltas = current.map((value, index) => value - previous[index]);
    // A replayed or out-of-order snapshot must not lower the watermark.
    if (deltas.some(delta => delta < 0)) continue;
    const [input, cached, written, output, reasoning] = deltas;
    if (cached + written > input || !input && !output) continue;
    const time = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN;
    if (!Number.isFinite(time)) continue;
    previous = current;
    result.push(event(seq, time, {
      inputTokens: input - cached - written,
      cacheReadTokens: cached,
      cacheWriteTokens: written,
      outputTokens: output,
      reasoningTokens: Math.min(reasoning, output),
    }, model));
  }
  return result;
}

export function formatDshGoTokenCount(value: number): string {
  if (value < 1000) return String(value);
  if (value < 100_000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (value < 1_000_000) return `${Math.round(value / 1000)}k`;
  return `${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
}

export function summarizeCodexUsage(lines: Iterable<string>) {
  const calls = codexUsageEvents(lines);
  return calls.length ? formatDshGoUsage(calls) : undefined;
}

export function formatDshGoUsage(calls: readonly DshGoUsageEvent[]) {
  let input = 0, cached = 0, cacheWrite = 0, output = 0, reasoning = 0;
  for (const call of calls) {
    input += call.data.usage.inputTokens;
    cached += call.data.usage.cacheReadTokens;
    cacheWrite += call.data.usage.cacheWriteTokens;
    output += call.data.usage.outputTokens;
    reasoning += call.data.usage.reasoningTokens;
  }
  const prompt = input + cached + cacheWrite;
  return {
    total: formatDshGoTokenCount(prompt + output), input: formatDshGoTokenCount(input),
    cached: formatDshGoTokenCount(cached), cacheWrite: formatDshGoTokenCount(cacheWrite),
    output: formatDshGoTokenCount(output), reasoning: formatDshGoTokenCount(reasoning),
    calls: String(calls.length), hit: prompt ? `${Math.round(cached / prompt * 100)}%` : '—',
  };
}
