import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { broadcastSessionUpsertedBatch, connectedClients } from '@/modules/websocket/index.js';
import { isWorkspaceProjectVisible } from '@/shared/utils.js';
import { getProjectSessionsPage, getProjectsWithSessions } from '@/modules/projects/services/projects-with-sessions-fetch.service.js';

test('workspace scope filters projects, providers, pages, counts, search candidates and realtime without deleting history', async () => {
  const previous = { database: process.env.DATABASE_PATH, root: process.env.CLOUDCLI_SESSION_ROOT, provider: process.env.CLOUDCLI_SESSION_PROVIDER };
  const directory = await mkdtemp(path.join(os.tmpdir(), 'workspace-display-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  process.env.CLOUDCLI_SESSION_ROOT = '/home/researcher/';
  process.env.CLOUDCLI_SESSION_PROVIDER = 'codex';
  await initializeDatabase();
  try {
    sessionsDb.createSession('root', 'codex', '/home/researcher', 'Native root title');
    sessionsDb.createSession('child', 'codex', '/home/researcher/src/example', 'Native child title');
    sessionsDb.createSession('other-provider', 'claude', '/home/researcher', 'Other');
    sessionsDb.createSession('temporary', 'codex', '/tmp/example', 'Temporary');
    sessionsDb.createSession('sibling', 'codex', '/home/researcher-other', 'Sibling');
    sessionsDb.createSession('archive-in', 'codex', '/home/researcher', 'Archive');
    sessionsDb.createSession('archive-out', 'codex', '/tmp/example', 'Archive outside');
    sessionsDb.updateSessionIsArchived('archive-in', true);
    sessionsDb.updateSessionIsArchived('archive-out', true);
    assert.deepEqual(sessionsDb.getAllSessions().map((row) => row.session_id).sort(), ['child', 'root']);
    assert.deepEqual(sessionsDb.getArchivedSessions().map((row) => row.session_id), ['archive-in']);
    assert.equal(sessionsDb.getRecentSessionsPage(1, 0).total, 2);
    assert.equal(sessionsDb.getRecentSessionsPage(1, 1).sessions.length, 1);
    assert.equal(sessionsDb.getRecentSessionsPage(1, 2).sessions.length, 0);
    assert.equal(sessionsDb.countSessionsByProjectPath('/home/researcher'), 1);
    assert.equal(sessionsDb.getSessionsByProjectPathPage('/home/researcher', 1, 0)[0].custom_name, 'Native root title');
    assert.equal(sessionsDb.getSessionsByProjectPath('/tmp/example').length, 0);
    const projects = await getProjectsWithSessions({ skipSynchronization: true });
    assert.deepEqual(projects.map((project) => project.path).sort(), ['/home/researcher', '/home/researcher/src/example']);
    const root = projects.find((project) => project.path === '/home/researcher')!;
    assert.equal((await getProjectSessionsPage(root.projectId)).sessionMeta.total, 1);
    assert.equal(isWorkspaceProjectVisible('/home/researcher-other'), false);
    assert.equal(isWorkspaceProjectVisible('/home/researcher/../someone'), false);
    const frames: string[] = [];
    const connection = { readyState: 1, send: (frame: string) => frames.push(frame) };
    connectedClients.add(connection);
    try {
      await broadcastSessionUpsertedBatch(['root', 'temporary', 'other-provider', 'sibling']);
      assert.equal(frames.length, 1);
      assert.equal(JSON.parse(frames[0]).session.summary, 'Native root title');
    } finally { connectedClients.delete(connection); }
    // Filtering is reversible; native rows and archive records still exist.
    assert.ok(sessionsDb.getSessionById('temporary'));
    assert.equal(sessionsDb.getSessionsByProjectPathIncludingArchived('/home/researcher').length, 3);
    delete process.env.CLOUDCLI_SESSION_ROOT;
    delete process.env.CLOUDCLI_SESSION_PROVIDER;
    assert.equal(sessionsDb.getAllSessions().length, 5);
  } finally {
    closeConnection();
    for (const [key, value] of [['DATABASE_PATH', previous.database], ['CLOUDCLI_SESSION_ROOT', previous.root], ['CLOUDCLI_SESSION_PROVIDER', previous.provider]]) {
      if (value === undefined) delete process.env[key!]; else process.env[key!] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
