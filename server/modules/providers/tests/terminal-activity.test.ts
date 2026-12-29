import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { readTerminalActivity } from '@/modules/providers/services/terminal-activity.service.js';

const at = (seconds: number) => new Date(1_700_000_000_000 + seconds * 1000).toISOString();
const codex = (type: string, seconds: number) => JSON.stringify({ type: 'event_msg', timestamp: at(seconds), payload: { type } }) + '\n';

test('explicit user questions wait for their matching answer without treating ordinary tool calls as permission requests', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-question-'));
  try {
    for (const provider of ['claude', 'codex']) {
      const file = path.join(root, `${provider}.jsonl`);
      const row = (payload: unknown, seconds: number) => JSON.stringify({ timestamp: at(seconds), ...(provider === 'codex' ? { type: 'response_item', payload } : payload as object) }) + '\n';
      const input = { provider, jsonlPath: file, terminalActive: true, submittedAt: null };
      await writeFile(file, provider === 'codex' ? codex('task_started', 0) : row({ type: 'user', message: { content: 'hello' } }, 0));
      await appendFile(file, row(provider === 'codex' ? { type: 'function_call', name: 'exec_command', call_id: 'ordinary' } : { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', id: 'ordinary' }] } }, 1));
      assert.equal((await readTerminalActivity(input)).state, 'running');
      await appendFile(file, row(provider === 'codex' ? { type: 'function_call', name: 'request_user_input', call_id: 'question' } : { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 'question' }] } }, 2));
      assert.equal((await readTerminalActivity(input)).state, 'action_required');
      await appendFile(file, row(provider === 'codex' ? { type: 'function_call_output', call_id: 'ordinary', output: 'done' } : { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'ordinary' }] } }, 3));
      assert.equal((await readTerminalActivity(input)).state, 'action_required');
      await appendFile(file, row(provider === 'codex' ? { type: 'function_call_output', call_id: 'question', output: 'answer' } : { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'question' }] } }, 4));
      const resumed = await readTerminalActivity(input);
      assert.equal(resumed.state, 'running');
      assert.equal(resumed.startedAt, Date.parse(at(0)));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Codex keeps loading through intermediate messages and tools, stops only at turn completion and restores after reload', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-activity-'));
  const file = path.join(root, 'codex.jsonl');
  const input = { provider: 'codex', jsonlPath: file, terminalActive: true, submittedAt: null };
  try {
    await writeFile(file, codex('task_started', 0));
    let result = await readTerminalActivity(input);
    assert.equal(result.state, 'running');
    assert.equal(result.startedAt, Date.parse(at(0)));
    await appendFile(file, JSON.stringify({ ignored: 'x'.repeat(300000) }) + '\n');
    const largeOutput = await readTerminalActivity(input);
    assert.equal(largeOutput.state, 'running');
    assert.equal(largeOutput.startedAt, Date.parse(at(0)));
    await appendFile(file, JSON.stringify({ type: 'response_item', timestamp: at(2), payload: { type: 'message', role: 'assistant' } }) + '\n');
    assert.equal((await readTerminalActivity(input)).state, 'running');
    await appendFile(file, JSON.stringify({ type: 'response_item', timestamp: at(3), payload: { type: 'function_call_output' } }) + '\n');
    assert.equal((await readTerminalActivity(input)).state, 'running');
    await appendFile(file, codex('task_complete', 4));
    result = await readTerminalActivity(input);
    assert.equal(result.state, 'completed');
    assert.equal(result.updatedAt, Date.parse(at(4)));
    assert.deepEqual(await readTerminalActivity(input), result);
    await appendFile(file, codex('task_started', 5) + codex('turn_aborted', 6));
    assert.equal((await readTerminalActivity(input)).state, 'interrupted');
    await appendFile(file, codex('task_started', 7) + codex('task_failed', 8));
    assert.equal((await readTerminalActivity(input)).state, 'failed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('delivery waits for newer execution evidence; no fixed timeout fabricates completion', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-delivery-'));
  const file = path.join(root, 'codex.jsonl');
  const submittedAt = Date.parse(at(5));
  const input = { provider: 'codex', jsonlPath: file, terminalActive: true, submittedAt };
  try {
    await writeFile(file, codex('task_complete', 4));
    assert.equal((await readTerminalActivity(input, submittedAt + 100)).state, 'awaiting');
    assert.equal((await readTerminalActivity(input, submittedAt + 31000)).state, 'unconfirmed');
    await appendFile(file, codex('task_started', 6));
    assert.equal((await readTerminalActivity(input, submittedAt + 3600000)).state, 'running');
    assert.equal((await readTerminalActivity({ ...input, terminalActive: false })).state, 'stopped');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bounded tails tolerate partial writes and recover when a completion record finishes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-tail-'));
  const file = path.join(root, 'codex.jsonl');
  const input = { provider: 'codex', jsonlPath: file, terminalActive: true, submittedAt: null };
  try {
    await writeFile(file, codex('task_started', 0) + JSON.stringify({ ignored: 'x'.repeat(300000) }) + '\n'
      + JSON.stringify({ type: 'response_item', timestamp: at(2), payload: { type: 'custom_tool_call' } }) + '\n');
    const truncated = await readTerminalActivity(input);
    assert.equal(truncated.state, 'running');
    assert.equal(truncated.startedAt, null, 'do not invent a start time when it is outside the tail');
    const completion = JSON.stringify({ type: 'event_msg', timestamp: at(4), payload: { type: 'task_complete', duration_ms: 3972 } }) + '\n';
    await appendFile(file, completion.slice(0, 40));
    assert.equal((await readTerminalActivity(input)).state, 'running');
    await appendFile(file, completion.slice(40));
    const settled = await readTerminalActivity(input);
    assert.equal(settled.state, 'completed');
    assert.equal(settled.startedAt, null);
    assert.equal(settled.durationMs, 3972, 'the provider total works even when the start is outside the tail');
    await appendFile(file, codex('task_started', 5));
    assert.equal((await readTerminalActivity(input)).durationMs, undefined);
    assert.equal((await readTerminalActivity({ ...input, jsonlPath: root })).state, 'unknown');
    assert.equal((await readTerminalActivity({ ...input, jsonlPath: '/nonexistent/transcript' })).state, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Claude tool use stays busy; end_turn and turn_duration end a turn, unsupported protocols stay unknown', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'claude-activity-'));
  const file = path.join(root, 'claude.jsonl');
  const input = { provider: 'claude', jsonlPath: file, terminalActive: true, submittedAt: null };
  const row = (type: string, seconds: number, fields = {}) => JSON.stringify({ type, timestamp: at(seconds), ...fields }) + '\n';
  try {
    await writeFile(file, row('user', 0) + row('assistant', 1, { message: { stop_reason: 'tool_use' } }) + row('user', 2));
    assert.equal((await readTerminalActivity(input)).state, 'running');
    await appendFile(file, row('assistant', 3, { message: { stop_reason: 'end_turn' } }));
    assert.equal((await readTerminalActivity(input)).state, 'completed');
    await appendFile(file, row('system', 4, { subtype: 'turn_duration', durationMs: 3825 }));
    const settled = await readTerminalActivity(input);
    assert.equal(settled.state, 'completed');
    assert.equal(settled.durationMs, 3825);
    await appendFile(file, row('result', 5, { is_error: true }));
    assert.equal((await readTerminalActivity(input)).state, 'failed');
    assert.equal((await readTerminalActivity({ ...input, provider: 'opencode' })).state, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a Codex completion with a native error is failed rather than completed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-error-activity-'));
  try {
    const file = path.join(root, 'session.jsonl');
    const completion = JSON.stringify({
      type: 'event_msg', timestamp: at(4), payload: {
        type: 'task_complete', duration_ms: 4000, error: { message: 'Usage limit exceeded.' },
      },
    });
    await writeFile(file, codex('task_started', 0) + completion + '\n');
    const activity = await readTerminalActivity({ provider: 'codex', jsonlPath: file, terminalActive: true, submittedAt: null });
    assert.equal(activity.state, 'failed');
    assert.equal(activity.durationMs, 4000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a sidebar preview only follows visible Codex updates within one live turn', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-progress-'));
  const file = path.join(root, 'turn.jsonl');
  const input = { provider: 'codex', jsonlPath: file, terminalActive: true, submittedAt: null };
  const append = (text: string, phase = 'commentary', role = 'assistant', type = 'output_text') => appendFile(file,
    JSON.stringify({ type: 'response_item', timestamp: at(2),
      payload: { type: 'message', role, phase, content: [{ type, text }] } }) + '\n');
  const preview = async () => (await readTerminalActivity(input)).progress;
  try {
    await writeFile(file, codex('task_started', 1));
    await append('Do not use this prompt', 'commentary', 'user');
    await append('Not visible', 'analysis');
    await append('Not visible either', 'commentary', 'assistant', 'input_text');
    assert.equal(await preview(), undefined);
    const summary = '正在核对手机侧栏的标题和摘要。';
    await append('**' + summary + '** 下一步再检查菜单。');
    await appendFile(file, JSON.stringify({ type: 'response_item', timestamp: at(3),
      payload: { type: 'function_call_output', output: 'No tool output' } }) + '\n');
    assert.equal(await preview(), summary);
    await appendFile(file, codex('request_user_input', 4));
    assert.equal(await preview(), summary);
    assert.equal((await readTerminalActivity({ ...input, terminalActive: false })).progress, undefined);
    assert.equal((await readTerminalActivity({ ...input, submittedAt: Date.parse(at(5)) })).progress, undefined);
    await appendFile(file, codex('task_complete', 6) + codex('task_started', 7));
    assert.equal(await preview(), undefined);
    for (const unsafe of ['密码是 1234', '查看 /private/doc', 'Bearer abc', 'name@example.com', 'sk-demo-value', '<tool_call>', '127.0.0.1']) {
      await append('正在编辑');
      await append(unsafe);
      assert.equal(await preview(), undefined);
    }
    await append('进'.repeat(120));
    assert.equal((await preview())?.length, 72);
    await appendFile(file, codex('turn_aborted', 8));
    assert.equal(await preview(), undefined);
    await append('正在排查中断问题');
    await append('最终答复', 'final_answer');
    assert.equal(await preview(), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
