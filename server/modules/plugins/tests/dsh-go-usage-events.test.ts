import assert from 'node:assert/strict';
import test from 'node:test';

import { codexUsageEvents } from '../dsh-go-usage-events.service.js';

test('converts cumulative Codex usage to DSH Go calls without billing cached input twice', () => {
  const timestamp = '2026-11-29T11:44:36.736Z';
  const tokenCount = (input: number, cached: number, write: number, output: number, reasoning: number) =>
    JSON.stringify({ type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: {
      input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write,
      output_tokens: output, reasoning_output_tokens: reasoning,
    } } } });
  const first = tokenCount(100, 60, 12, 30, 15);
  const second = tokenCount(220, 140, 12, 50, 20);
  const results = codexUsageEvents([
    JSON.stringify({ type: 'turn_context', payload: { model: 'a' } }), first, first,
    '{partial', tokenCount(20, 10, 0, 2, 0), second,
    JSON.stringify({ type: 'turn_context', payload: { model: 'b' } }), tokenCount(230, 140, 12, 53, 21),
  ]);
  assert.deepEqual(results.map(row => [row.seq, row.data.message.source.model, row.data.usage]), [
    [2, 'a', { inputTokens: 28, cacheReadTokens: 60, cacheWriteTokens: 12, outputTokens: 30, reasoningTokens: 15 }],
    [6, 'a', { inputTokens: 40, cacheReadTokens: 80, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 5 }],
    [8, 'b', { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 3, reasoningTokens: 1 }],
  ]);
  assert(results.every(row => row.type === 'assistant/message' && row.time === Date.parse(timestamp)));
});
