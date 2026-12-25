import assert from 'node:assert/strict';
import test from 'node:test';

import { createTerminalNotificationObserver } from '@/modules/providers/services/terminal-notifications.service.js';
import type { DeviceNotificationEvent } from '@/shared/types.js';

test('terminal observation delivers completion and explicit confirmation to all opted-in users but ignores old, ordinary and SDK events', async () => {
  const calls: Array<{ userId: number | string | null | undefined; event: DeviceNotificationEvent }> = [];
  let active = true;
  let state: 'running' | 'action_required' | 'completed' = 'completed';
  let at = 99;
  const observe = createTerminalNotificationObserver({
    session: () => ({ session_id: 'canonical', provider: 'codex', provider_session_id: 'native', project_path: '/tmp', jsonl_path: '/tmp/transcript.jsonl', custom_name: 'Paper experiment', title_origin: null, recent_topic: null, recent_topic_source: null, model: null, effort: null, forked_from_session_id: null, isArchived: 0, created_at: '', updated_at: '' }),
    active: () => active,
    activity: async () => ({ state, startedAt: 100, updatedAt: at, submittedAt: null }),
    recipients: () => [1, 2], notify: async (input) => { calls.push(input); },
  }, 100);
  await observe('native'); assert.equal(calls.length, 0, 'old history does not generate notifications');
  at = 101; state = 'running'; await observe('native'); assert.equal(calls.length, 0);
  state = 'action_required'; await observe('native');
  assert.deepEqual(calls.map((call) => call.userId), [1, 2]);
  assert.equal(calls[0].event.code, 'permission.required');
  assert.equal(calls[0].event.meta?.sessionName, 'Paper experiment');
  state = 'completed'; at = 102; await observe('native');
  assert.equal(calls[2].event.code, 'run.stopped');
  assert.notEqual(calls[0].event.dedupeKey, calls[2].event.dedupeKey);
  active = false; await observe('native'); assert.equal(calls.length, 4, 'SDK notification remains owned by its existing emitter');
});
