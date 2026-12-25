import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

test('native Claude hook records only explicit permission/elicitation events and never emits a permission decision or stores tool inputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'claude-notify-hook-'));
  try {
    const { writeTerminalNotificationSignal } = await import(pathToFileURL(path.resolve('scripts/notify-terminal-hook.mjs')).href);
    const invoke = (event: unknown) => writeTerminalNotificationSignal(event, root);
    assert.equal(await invoke({ hook_event_name: 'Notification', notification_type: 'idle_prompt', session_id: 's' }), false);
    assert.equal((await readdir(root)).length, 0);
    assert.equal(await invoke({ hook_event_name: 'Notification', notification_type: 'permission_prompt', session_id: 'native-session', message: 'private prompt', tool_input: { secret: 'do-not-store' } }), true);
    const files = await readdir(root);
    assert.equal(files.length, 1);
    const raw = await readFile(path.join(root, files[0]), 'utf8');
    assert.equal(raw.includes('private prompt'), false);
    assert.equal(raw.includes('do-not-store'), false);
    const signal = JSON.parse(raw);
    assert.equal(signal.type, 'permission_prompt');
    assert.equal(signal.sessionId, 'native-session');
    assert.ok(Number.isFinite(signal.at));
  } finally { await rm(root, { recursive: true, force: true }); }
});
