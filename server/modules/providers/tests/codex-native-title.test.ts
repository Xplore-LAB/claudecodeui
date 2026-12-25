import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { codexAppServer } from '../list/codex/codex-app-server.client.js';
import { CodexSessionNames } from '../list/codex/codex-session-names.service.js';

test('the installed Codex app-server persists sidebar renames in its native metadata', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'codex-native-rename-'));
  const previousHome = process.env.CODEX_HOME;
  const previousDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(home, 'cloudcli.db');
  process.env.CODEX_HOME = home;
  try {
    const id = randomUUID();
    const timestamp = new Date().toISOString();
    const directory = path.join(home, 'sessions', ...timestamp.slice(0, 10).split('-'));
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`);
    await writeFile(file, [
      { timestamp, type: 'session_meta', payload: {
        id, timestamp, cwd: home, originator: 'codex_cli_rs', cli_version: '0.163.0',
        source: 'cli', model_provider: 'openai', base_instructions: { text: '' },
      } },
      { timestamp, type: 'response_item', payload: {
        type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Isolated rename fixture.' }],
      } },
    ].map((row) => JSON.stringify(row)).join('\n') + '\n');
    closeConnection();
    await initializeDatabase();
    sessionsDb.createAppSession('app-title', 'codex', home, '新对话');
    const names = new CodexSessionNames();
    await sessionsService.renameSessionById('app-title', '首轮之前手动命名');
    sessionsDb.assignProviderSessionId('app-title', id);
    await names.synchronize();
    assert.equal((await names.read()).names.get(id), '首轮之前手动命名');
    assert.equal(sessionsDb.getSessionById('app-title')?.title_origin, 'manual');

    await sessionsService.renameSessionById('app-title', '网页端手动改名');
    assert.equal((await names.read()).names.get(id), '网页端手动改名');
    await codexAppServer.setThreadName(id, '原生重命名验收');
    assert.equal(await codexAppServer.setGeneratedThreadName(id, '过期的自动标题', (current) => current === '网页端手动改名'), false);
    await names.synchronize();
    assert.equal(sessionsDb.getSessionById('app-title')?.custom_name, '原生重命名验收');
    assert.equal((await names.read()).names.get(id), '原生重命名验收');
    sessionsDb.updateSessionRecentTopic('app-title', id, '已核对两端标题', 'test-version');
    assert.equal((await names.read()).names.get(id), '原生重命名验收');
  } finally {
    closeConnection();
    if (previousDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousDb;
    if (previousHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  }
});
