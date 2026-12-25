import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Codex } from '@openai/codex-sdk';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { createProviderRuntimeService } from '@/modules/providers/services/provider-runtime.service.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { AppError } from '@/shared/utils.js';

test('the real app-server retains native forks but cannot fork a legacy exec record', { concurrency: false }, async () => {
  const temporaryHome = await mkdtemp(path.join(os.tmpdir(), 'codex-native-policy-'));
  const previousCodexHome = process.env.CODEX_HOME;
  // Isolate the official CLI's test data; never touch the user's Codex home.
  process.env.CODEX_HOME = temporaryHome;
  try {
    const date = new Date().toISOString();
    const directory = path.join(temporaryHome, 'sessions', ...date.slice(0, 10).split('-'));
    await mkdir(directory, { recursive: true });
    const createRecord = async (source: string) => {
      const id = randomUUID();
      const file = path.join(directory, `rollout-${date.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`);
      const rows = [
        { timestamp: date, type: 'session_meta', payload: {
          id, timestamp: date, cwd: temporaryHome, originator: 'codex_cli_rs', cli_version: '0.163.0',
          source, model_provider: 'openai', base_instructions: { text: '' },
        } },
        { timestamp: date, type: 'response_item', payload: {
          type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic compatibility fixture.' }],
        } },
      ];
      await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      return { id, file };
    };
    const native = await createRecord('cli');
    const legacy = await createRecord('exec');
    const nativeFork = await codexAppServer.forkThread({ threadId: native.id, cwd: temporaryHome });
    const metadata = JSON.parse((await readFile(nativeFork.path, 'utf8')).split('\n')[0]);
    assert.notEqual(nativeFork.threadId, native.id);
    assert.notEqual(metadata.payload.source, 'exec');

    const before = await readdir(directory);
    const original = await readFile(legacy.file, 'utf8');
    await assert.rejects(codexAppServer.forkThread({ threadId: legacy.id, cwd: temporaryHome }),
      (error: unknown) => error instanceof AppError && error.code === 'CODEX_INTERACTIVE_REQUIRED');
    assert.deepEqual(await readdir(directory), before, 'reject before another rollout is created');
    assert.equal(await readFile(legacy.file, 'utf8'), original, 'legacy record remains intact');
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await rm(temporaryHome, { recursive: true, force: true });
  }
});

test('the production dispatcher cannot turn unknown, pending or orphaned IDs into exec sessions', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-dispatch-policy-'));
  const previousDatabasePath = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  const start = t.mock.method(Codex.prototype, 'startThread', () => { throw new Error('Must not start an exec thread'); });
  const resume = t.mock.method(Codex.prototype, 'resumeThread', () => { throw new Error('Must not resume a nonexistent record'); });
  try {
    await initializeDatabase();
    sessionsDb.createAppSession('pending-native-cli', 'codex', directory);
    sessionsDb.createSession('orphaned-native-id', 'codex', directory, 'Orphan', undefined, undefined, path.join(directory, 'missing.jsonl'));
    const runtime = createProviderRuntimeService();
    for (const sessionId of ['unknown-native-id', 'pending-native-cli', 'orphaned-native-id']) {
      const messages: unknown[] = [];
      await runtime.run('codex', 'Synthetic policy check', { sessionId }, { isWebSocketWriter: true, send: (message) => messages.push(message) });
      assert.ok(messages.some((message: any) => message.kind === 'error' && message.content.includes('非交互新建已禁用')), JSON.stringify(messages));
    }
    assert.equal(start.mock.callCount(), 0);
    assert.equal(resume.mock.callCount(), 0);
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDatabasePath;
    await rm(directory, { recursive: true, force: true });
  }
});
