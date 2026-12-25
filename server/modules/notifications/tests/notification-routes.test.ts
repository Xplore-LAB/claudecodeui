import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

import type { Request, Response } from 'express';

import { closeConnection, initializeDatabase, sessionsDb, userDb } from '@/modules/database/index.js';
import { providerRuntimeService, sessionsService } from '@/modules/providers/index.js';
import router from '@/modules/notifications/notifications.routes.js';
import { appendNotificationFeed } from '@/modules/notifications/services/notification-feed.service.js';

test('device enrollment returns its baseline cursor; event parsing enforces per-user opt-in and valid cursors; a test request emits a notification', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'notification-routes-'));
  const previous = process.env.DATABASE_PATH;
  closeConnection(); process.env.DATABASE_PATH = path.join(root, 'auth.db'); await writeFile(process.env.DATABASE_PATH, ''); await initializeDatabase();
  const invoke = (route: string, method: string, userId: number, data: { body?: unknown; query?: Record<string, string> }) => new Promise<any>((resolve, reject) => {
    const layer = router.stack.find((entry) => entry.route?.path === route && entry.route.stack.some((handler) => handler.method === method));
    assert.ok(layer?.route);
    const res = new EventEmitter() as EventEmitter & { status: (value: number) => unknown; json: (value: unknown) => void };
    let status = 200;
    res.status = (value) => { status = value; return res; };
    res.json = (value) => resolve({ status, value });
    layer.route.stack[0].handle({ user: { id: userId }, query: {}, ...data } as unknown as Request, res as unknown as Response, reject);
  });
  try {
    const userId = Number(userDb.createUser('notification-owner', 'test').id);
    const otherId = Number(userDb.createUser('other-device-owner', 'test').id);
    const enrolled = await invoke('/endpoints/current', 'post', userId, { body: { channel: 'android', endpointId: 'phone-one' } });
    assert.equal(enrolled.value.cursor, 0);
    assert.equal(enrolled.value.preferences.channels.android, true);
    await assert.rejects(invoke('/events', 'get', otherId, { query: { deviceId: 'phone-one', after: '0' } }), { code: 'NOTIFICATIONS_DISABLED' });
    await assert.rejects(invoke('/events', 'get', userId, { query: { deviceId: 'phone-one', after: '-1' } }), { statusCode: 400 });
    await assert.rejects(invoke('/events', 'get', userId, { query: { deviceId: 'phone-one', after: 'NaN' } }), { statusCode: 400 });
    appendNotificationFeed(userId, { title: 'Named task', body: 'Task completed', data: { code: 'run.stopped', provider: 'codex', sessionId: 's', sessionName: 'Named task', tag: 'task' } });
    const received = await invoke('/events', 'get', userId, { query: { deviceId: 'phone-one', after: '0' } });
    assert.equal(received.value.events.length, 1);
    assert.equal(received.value.events[0].payload.title, 'Named task');
    const baseline = received.value.cursor;
    assert.equal((await invoke('/test', 'post', userId, {})).value.success, true);
    const tested = await invoke('/events', 'get', userId, { query: { deviceId: 'phone-one', after: String(baseline) } });
    assert.equal(tested.value.events[0].payload.data.code, 'notification.test');
    assert.equal(tested.value.live, undefined);
    const waitingId = sessionsDb.createSession('waiting-source', 'codex', root, 'Needs approval');
    const runningId = sessionsDb.createSession('running-source', 'codex', root, 'Running task');
    const running = mock.method(sessionsService, 'listRunningSessions', async () => [
      { sessionId: waitingId, provider: 'codex', startedAt: 100, lastSeq: 1 },
      { sessionId: runningId, provider: 'codex', startedAt: 200, lastSeq: 1 },
    ]);
    const pending = mock.method(providerRuntimeService, 'getPendingApprovalsForSession', (id: string) => id === waitingId ? [{}] : []);
    try {
      const live = await invoke('/events', 'get', userId, { query: { deviceId: 'phone-one', live: '1' } });
      assert.equal(live.value.live.count, 2);
      assert.deepEqual(live.value.live.task, { sessionId: waitingId, title: 'Needs approval', startedAt: 100, waiting: true });
    } finally {
      running.mock.restore();
      pending.mock.restore();
    }
  } finally {
    closeConnection(); if (previous === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previous;
    await rm(root, { recursive: true, force: true });
  }
});
