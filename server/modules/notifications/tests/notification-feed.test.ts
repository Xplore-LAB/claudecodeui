import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, notificationPreferencesDb, userDb } from '@/modules/database/index.js';
import { appendNotificationFeed, pollNotificationFeed } from '@/modules/notifications/services/notification-feed.service.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/services/notification-orchestrator.service.js';
import type { DeviceNotificationPayload } from '@/shared/types.js';

async function database(run: () => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'device-notifications-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection(); process.env.DATABASE_PATH = path.join(root, 'auth.db'); await writeFile(process.env.DATABASE_PATH, ''); await initializeDatabase();
  try { await run(); }
  finally { closeConnection(); if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous; await rm(root, { recursive: true, force: true }); }
}
function snapshot(userId: number) {
  const controller = new AbortController(); controller.abort();
  return pollNotificationFeed(userId, 0, controller.signal);
}
const payload: DeviceNotificationPayload = { title: 'Named task', body: 'Task completed', data: { sessionId: 's', provider: 'codex', code: 'run.stopped', sessionName: 'Named task', tag: 'codex:s:run.stopped' } };

test('feeds establish a silent baseline, wake a long poll, retain events across reopen and suppress stable duplicates', async () => database(async () => {
  const signal = new AbortController().signal;
  assert.deepEqual(await pollNotificationFeed(1, null, signal), { cursor: 0, events: [] });
  const pending = pollNotificationFeed(1, 0, signal);
  assert.equal(appendNotificationFeed(1, payload, 'terminal:s:completed:123'), true);
  const first = await pending;
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].payload.title, 'Named task');
  assert.equal(appendNotificationFeed(1, payload, 'terminal:s:completed:123'), false);
  closeConnection(); await initializeDatabase();
  assert.equal((await snapshot(1)).events.length, 1);
  assert.equal(appendNotificationFeed(1, payload, 'terminal:s:completed:123'), false);
  assert.deepEqual((await pollNotificationFeed(1, null, signal)).events, []);
  const controller = new AbortController();
  const aborted = pollNotificationFeed(1, first.cursor, controller.signal);
  controller.abort();
  assert.equal((await aborted).events.length, 0);
}));

test('a hundred retained events remain ordered and user feeds are isolated', async () => database(async () => {
  for (let index = 0; index < 105; index++) appendNotificationFeed(1, payload);
  const result = await snapshot(1);
  assert.equal(result.events.length, 100);
  assert.ok(result.events.every((event, index) => index === 0 || event.id > result.events[index - 1].id));
  assert.equal((await snapshot(2)).events.length, 0);
}));

test('dispatcher honors event/channel opt-outs and does not deduplicate different users against one another', async () => database(async () => {
  const users = [Number(userDb.createUser('one', 'test').id), Number(userDb.createUser('two', 'test').id)];
  const event = createNotificationEvent({ provider: 'codex', code: 'permission.required', kind: 'action_required', sessionId: 'cross-user', dedupeKey: 'terminal:cross-user:permission:1' });
  await notifyUserIfEnabled({ userId: users[0], event });
  assert.equal((await snapshot(users[0])).events.length, 0, 'no implicit channel opt-in');
  for (const userId of users) {
    const prefs = notificationPreferencesDb.getPreferences(userId);
    notificationPreferencesDb.updatePreferences(userId, { ...prefs, channels: { ...prefs.channels, android: true } });
    await notifyUserIfEnabled({ userId, event });
  }
  assert.equal((await snapshot(users[0])).events.length, 1);
  assert.equal((await snapshot(users[1])).events.length, 1);
  assert.deepEqual(notificationPreferencesDb.getEnabledUserIds(), users);
  const prefs = notificationPreferencesDb.getPreferences(users[0]);
  notificationPreferencesDb.updatePreferences(users[0], { ...prefs, events: { ...prefs.events, actionRequired: false } });
  await notifyUserIfEnabled({ userId: users[0], event: { ...event, dedupeKey: 'terminal:cross-user:permission:2' } });
  assert.equal((await snapshot(users[0])).events.length, 1);
}));
