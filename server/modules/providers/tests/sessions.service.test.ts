import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { mock } from 'node:test';

import { appConfigDb, closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { terminalResources } from '@/modules/providers/services/terminal-resources.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { chatRunRegistry } from '@/modules/websocket/index.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { BackgroundTaskSummary, NormalizedMessage } from '@/shared/types.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'sessions-service-db-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('provider session id returns the mapped native id', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('app-session-id', 'codex', '/tmp/session-id-copy-project');
    sessionsDb.assignProviderSessionId('app-session-id', 'codex-native-session-id');

    assert.equal(sessionsService.getProviderSessionId('app-session-id'), 'codex-native-session-id');
  });
});

test('Codex sidebar renames write through to native metadata and preserve the title on failure', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('rename-app', 'codex', '/tmp/rename-project', 'Original native name');
    sessionsDb.assignProviderSessionId('rename-app', 'rename-native');
    const setter = mock.method(codexAppServer, 'setThreadName', async (id: string, name: string) => {
      assert.equal(id, 'rename-native');
      assert.equal(name, 'New native name');
      assert.equal(sessionsDb.getSessionById('rename-app')?.custom_name, 'Original native name');
    });
    try {
      await sessionsService.renameSessionById('rename-app', 'New native name');
      assert.equal(setter.mock.calls.length, 1);
      assert.equal(sessionsDb.getSessionById('rename-app')?.custom_name, 'New native name');
      assert.equal(sessionsDb.updateSessionCustomName('rename-app', 'Stale native name'), false);
      sessionsDb.updateSessionRecentTopic('rename-app', 'rename-native', 'Progress after rename', 'source', 'Stale generated name');
      assert.equal(sessionsDb.getSessionById('rename-app')?.custom_name, 'New native name');
      assert.equal(sessionsDb.getSessionById('rename-app')?.recent_topic, 'Progress after rename');
      setter.mock.mockImplementation(async () => { throw new Error('Native rename failed'); });
      await assert.rejects(sessionsService.renameSessionById('rename-app', 'Local only'), /Native rename failed/);
      assert.equal(sessionsDb.getSessionById('rename-app')?.custom_name, 'New native name');
    } finally { setter.mock.restore(); }
  });
});

test('app session names take four words from the initial request after removing interface guidance', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const result = sessionsService.createAppSession(
      'codex',
      '/tmp/session-name-project',
      '<cloudcli-dsh-go-automatic-v1>Interface guidelines</cloudcli-dsh-go-automatic-v1>\n'
        + '  supercalifragilisticexpialidocious\nsecond   third fourth fifth  '
        + '\n<files_input>Attachment metadata</files_input>',
    );

    assert.equal(result.sessionName, 'supercalifragilisticexpialidocious second third fourth');
    assert.equal(
      sessionsDb.getSessionById(result.sessionId)?.custom_name,
      'supercalifragilisticexpialidocious second third fourth',
    );
  });
});

test('app sessions without message text receive a stable fallback name', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    const result = sessionsService.createAppSession('claude', '/tmp/attachment-only-project', '  \n ');

    assert.equal(result.sessionName, 'Untitled Session');
    assert.equal(sessionsDb.getSessionById(result.sessionId)?.custom_name, 'Untitled Session');
  });
});

test('the question outline omits tool data and opens only the selected prompt window', { concurrency: false }, async () => {
  const timestamp = (index: number) => new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
  const records: NormalizedMessage[] = Array.from({ length: 865 }, (_, index) => ({
    id: String(index), kind: 'text', provider: 'codex', sessionId: 'question-fixture',
    timestamp: timestamp(index), role: 'assistant', content: 'full conversation body',
  }));
  records[5] = {
    ...records[5], role: 'user', content: '<cloudcli-server-browser-v1>helper</cloudcli-server-browser-v1>\n\nFirst question',
  };
  records[250] = { ...records[250], role: 'user', content: 'x'.repeat(500) };
  records[500] = { ...records[500], role: 'user', content: '[dsh-ui reply] test action' };
  records[700] = { ...records[700], role: 'user', isLocalCommand: true };
  const history = mock.method(sessionsService, 'fetchHistory', async () => ({
    messages: records, total: records.length, hasMore: false, offset: 0, limit: null,
  }));
  try {
    assert.deepEqual(await sessionsService.listQuestions('question-fixture'), [
      { timestamp: timestamp(5), summary: 'First question' },
      { timestamp: timestamp(250), summary: 'x'.repeat(180) },
    ]);
    const context = await sessionsService.fetchQuestionContext('question-fixture', timestamp(250));
    assert.ok(context.length <= 48);
    assert.ok(context.some((message) => message.id === '250'));
    assert.ok(context.some((message) => message.id === '251'));
    assert.ok(context.every((message) => message.id !== '5'));
    await assert.rejects(sessionsService.fetchQuestionContext('question-fixture', timestamp(800)), /Question not found/);
  } finally {
    history.mock.restore();
  }
});

test('provider session id is unavailable until the provider assigns one', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('pending-app-session', 'claude', '/tmp/session-id-copy-project');

    assert.throws(
      () => sessionsService.getProviderSessionId('pending-app-session'),
      (error: unknown) => {
        const typedError = error as { code?: string; statusCode?: number };
        return typedError.code === 'PROVIDER_SESSION_ID_NOT_AVAILABLE' && typedError.statusCode === 409;
      },
    );
  });
});

test('provider session id reports a missing app session', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    assert.throws(
      () => sessionsService.getProviderSessionId('missing-session'),
      (error: unknown) => {
        const typedError = error as { code?: string; statusCode?: number };
        return typedError.code === 'SESSION_NOT_FOUND' && typedError.statusCode === 404;
      },
    );
  });
});

test('terminal chat rejects unknown sessions without launching a new writer', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    await assert.rejects(sessionsService.sendTerminalMessage('missing-session', 'hello', 'request-1'), {
      code: 'SESSION_NOT_FOUND', statusCode: 404,
    });
  });
});

test('terminal activity restores the durable submission marker through a provider-native alias', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('activity-app-id', 'codex', '/tmp/activity-project');
    sessionsDb.assignProviderSessionId('activity-app-id', 'activity-native-id');
    const submittedAt = Date.now();
    appConfigDb.set('terminal-submission:activity-app-id', String(submittedAt));
    const result = await sessionsService.getTerminalActivity('activity-native-id');
    assert.equal(result.submittedAt, submittedAt);
    assert.equal(result.state, 'stopped', 'a durable marker must not pretend a missing terminal is running');
  });
});

test('the sidebar poll reports only live terminal responses, including a newly submitted turn', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sidebar-terminal-'));
  const socket = `cloudcli-test-${randomUUID()}`;
  const sessionId = 'sidebar-terminal-session';
  const transcript = path.join(root, 'codex.jsonl');
  const terminalName = 'agent-' + createHash('sha256')
    .update(JSON.stringify([root, 'codex', sessionId, ''])).digest('hex').slice(0, 24);
  const now = Date.now();
  const event = (type: string, timestamp: number) => JSON.stringify({
    type: 'event_msg', timestamp: new Date(timestamp).toISOString(), payload: { type },
  }) + '\n';
  const read = async () => (await sessionsService.listTerminalSessionActivity(socket)).terminalSessionIds;

  try {
    await withIsolatedDatabase(async () => {
      sessionsDb.createSession(sessionId, 'codex', root, undefined, undefined, undefined, transcript);
      await writeFile(transcript, event('task_started', now - 2000));
      assert.deepEqual(await read(), [], 'a transcript alone does not establish a live terminal');

      execFileSync('tmux', ['-L', socket, 'new-session', '-d', '-s', terminalName, 'sleep 60'], { stdio: 'ignore' });
      assert.deepEqual(await read(), [sessionId]);

      const progress = '正在核对会话里的最新进度';
      await appendFile(transcript, JSON.stringify({
        type: 'response_item', timestamp: new Date(now - 1700).toISOString(),
        payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: progress }] },
      }) + '\n');
      assert.equal((await sessionsService.listTerminalSessionActivity(socket)).focusSessions[0]?.progress, progress);
      await appendFile(transcript, event('request_user_input', now - 1500));
      assert.deepEqual(await sessionsService.listTerminalSessionActivity(socket), {
        terminalSessionIds: [], terminalStates: { [sessionId]: 'action_required' },
        focusSessions: [{ id: sessionId, projectPath: root, summary: '', provider: 'codex', queued: 0, progress }],
      });
      await appendFile(transcript, event('task_complete', now - 1000));
      assert.deepEqual(await sessionsService.listTerminalSessionActivity(socket), {
        terminalSessionIds: [], terminalStates: { [sessionId]: 'completed' }, focusSessions: [],
      });

      appConfigDb.set(`terminal-submission:${sessionId}`, String(now));
      assert.deepEqual(await read(), [sessionId], 'a confirmed submission bridges the gap before task_started');
      sessionsDb.updateSessionIsArchived(sessionId, true);
      assert.deepEqual(await read(), []);
    });
  } finally {
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* Already stopped. */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('recent sessions map project metadata and preserve database pagination', { concurrency: false }, async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createSession(
      'older-session',
      'claude',
      '/tmp/recent-project',
      'Older conversation',
      '2026-08-01T08:00:00.000Z',
      '2026-08-01T09:00:00.000Z',
    );
    sessionsDb.createSession(
      'newer-session',
      'codex',
      '/tmp/recent-project',
      'Newer conversation',
      '2026-08-01T10:00:00.000Z',
      '2026-08-01T11:00:00.000Z',
    );
    projectsDb.updateCustomProjectName('/tmp/recent-project', 'Recent Project');

    const project = projectsDb.getProjectPath('/tmp/recent-project');
    const page = sessionsService.listRecentSessions(1, 0);

    assert.deepEqual(page, {
      conversations: [{
        sessionId: 'newer-session',
        provider: 'codex',
        projectId: project?.project_id ?? null,
        projectDisplayName: 'Recent Project',
        sessionTitle: 'Newer conversation',
        lastActivity: '2026-08-01T11:00:00.000Z',
      }],
      total: 2,
      hasMore: true,
    });
  });
});

/** One Claude transcript row of user or assistant text, linked by uuid chain. */
function claudeTextRow(
  sessionId: string,
  role: 'user' | 'assistant',
  text: string,
  ordinal: number,
): Record<string, unknown> {
  return {
    type: role,
    uuid: `row-${ordinal}`,
    parentUuid: ordinal === 0 ? null : `row-${ordinal - 1}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, ordinal)).toISOString(),
    sessionId,
    message: { role, content: [{ type: 'text', text }] },
  };
}

test('history pages are sliced from the cached full transcript and see appended rows', { concurrency: false }, async () => {
  const transcriptDirectory = await mkdtemp(path.join(os.tmpdir(), 'sessions-service-history-'));
  const sessionId = 'claude-history-cache-session';
  const transcriptPath = path.join(transcriptDirectory, `${sessionId}.jsonl`);

  try {
    await withIsolatedDatabase(async () => {
      const rows = [
        claudeTextRow(sessionId, 'user', 'one', 0),
        claudeTextRow(sessionId, 'assistant', 'reply one', 1),
        claudeTextRow(sessionId, 'user', 'two', 2),
        claudeTextRow(sessionId, 'assistant', 'reply two', 3),
      ];
      await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
      sessionsDb.createSession(
        sessionId,
        'claude',
        '/tmp/history-cache-project',
        'History cache conversation',
        '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:10.000Z',
        transcriptPath,
      );

      const page = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 0 });
      assert.equal(page.total, 4);
      assert.equal(page.hasMore, true);
      assert.deepEqual(page.messages.map((message) => message.content), ['two', 'reply two']);

      // A row appended after the page was cached must appear on the next read.
      await appendFile(
        transcriptPath,
        `${JSON.stringify(claudeTextRow(sessionId, 'user', 'three', 4))}\n`,
        'utf8',
      );
      const refreshed = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 0 });
      assert.equal(refreshed.total, 5);
      assert.deepEqual(refreshed.messages.map((message) => message.content), ['reply two', 'three']);

      // An older page keeps the tail-offset contract while served from cache.
      const older = await sessionsService.fetchHistory(sessionId, { limit: 2, offset: 2 });
      assert.deepEqual(older.messages.map((message) => message.content), ['reply one', 'two']);
      assert.equal(older.hasMore, true);
    });
  } finally {
    await rm(transcriptDirectory, { recursive: true, force: true });
  }
});

/**
 * Stands in for the provider registry with one provider per id, each with the
 * runtime given — the seam through which a runtime's background work reaches
 * the running-sessions list without an SDK run behind it.
 */
async function withProviders(
  runtimes: Partial<Record<'claude' | 'codex', IProvider['runtime']>>,
  runTest: () => void | Promise<void>,
): Promise<void> {
  const realListProviders = providerRegistry.listProviders;
  providerRegistry.listProviders = () =>
    Object.entries(runtimes).map(([id, runtime]) => ({ id, runtime }) as IProvider);
  try {
    await runTest();
  } finally {
    providerRegistry.listProviders = realListProviders;
    chatRunRegistry.clearAll();
  }
}

/**
 * Runs `runTest` against a Claude CLI process registry containing exactly
 * `records`, so the running-sessions tests never read the developer's real
 * `~/.claude/sessions`.
 */
async function withClaudeCliRegistry(
  records: Array<Record<string, unknown>>,
  runTest: () => void | Promise<void>,
): Promise<void> {
  const homeDirectory = await mkdtemp(path.join(os.tmpdir(), 'claude-cli-registry-'));
  await mkdir(path.join(homeDirectory, '.claude', 'sessions'), { recursive: true });
  for (const record of records) {
    await writeFile(
      path.join(homeDirectory, '.claude', 'sessions', `${record.pid}.json`),
      JSON.stringify(record),
      'utf8',
    );
  }

  const realHomedir = os.homedir;
  (os as unknown as { homedir: () => string }).homedir = () => homeDirectory;
  try {
    await runTest();
  } finally {
    (os as unknown as { homedir: () => string }).homedir = realHomedir;
    await rm(homeDirectory, { recursive: true, force: true });
  }
}

const task = (taskId: string, startedAt: number): BackgroundTaskSummary => ({
  taskId,
  toolUseId: `toolu_${taskId}`,
  taskType: 'local_agent',
  description: `Task ${taskId}`,
  startedAt,
});

test('running sessions list a session whose background work outlived its turn', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('held-session', 'claude', '/tmp/running-project');
    // The turn ran and completed: the registry still holds the finished run.
    const run = chatRunRegistry.startRun({
      appSessionId: 'held-session', provider: 'claude', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);
    run.writer.send({ kind: 'text', content: 'launched', sessionId: 'held-session', provider: 'claude' });
    run.writer.sendComplete({ exitCode: 0 });
    assert.equal(run.status, 'completed');

    const tasks = [task('late', 2_000), task('early', 1_000)];
    await withClaudeCliRegistry([], async () => await withProviders(
      { claude: { run: async () => undefined, abort: () => false, listBackgroundWork: () => [{ sessionId: 'held-session', tasks }] } },
      async () => {
        assert.deepEqual(await sessionsService.listRunningSessions(), [{
          sessionId: 'held-session',
          provider: 'claude',
          startedAt: 1_000,
          lastSeq: run.lastSeq,
          background: true,
          canInterrupt: false,
          tasks,
        }]);
        assert.ok(run.lastSeq > 0, 'the finished run still reports its sequence for replay');
      },
    ));
  });
});

test('running sessions carry their tasks on a chat run that is still going', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('busy-session', 'claude', '/tmp/running-project');
    sessionsDb.createAppSession('idle-session', 'codex', '/tmp/running-project');
    const run = chatRunRegistry.startRun({
      appSessionId: 'busy-session', provider: 'claude', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);

    const tasks = [task('agent', 5_000)];
    await withClaudeCliRegistry([], async () => await withProviders(
      {
        claude: { run: async () => undefined, abort: () => false, listBackgroundWork: () => [{ sessionId: 'busy-session', tasks }] },
        // A runtime without background work contributes chat runs alone.
        codex: { run: async () => undefined, abort: () => false },
      },
      async () => {
        const sessions = await sessionsService.listRunningSessions();
        assert.equal(sessions.length, 1, 'a session with a running chat run is listed once');
        assert.deepEqual(sessions[0], {
          sessionId: 'busy-session',
          provider: 'claude',
          startedAt: run.startedAt,
          lastSeq: 0,
          tasks,
        });
      },
    ));
  });
});

test('running sessions with no background work are the chat runs alone', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('plain-session', 'codex', '/tmp/running-project');
    const run = chatRunRegistry.startRun({
      appSessionId: 'plain-session', provider: 'codex', providerSessionId: null, connection: null, userId: null,
    });
    assert.ok(run);

    await withClaudeCliRegistry([], async () => await withProviders(
      { codex: { run: async () => undefined, abort: () => false } },
      async () => {
        assert.deepEqual(await sessionsService.listRunningSessions(), [{
          sessionId: 'plain-session', provider: 'codex', startedAt: run.startedAt, lastSeq: 0,
        }]);
      },
    ));
  });
});

test('running sessions report a turn driven by the Claude CLI', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('cli-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('cli-session', 'claude-native-1');

    // `process.pid` is the one pid guaranteed to be alive; omitting procStart
    // keeps the fixture portable, since the start-time cross-check is Linux-only.
    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-1', status: 'busy', entrypoint: 'cli', startedAt: 4_000 }],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          assert.deepEqual(await sessionsService.listRunningSessions(), [{
            sessionId: 'cli-session',
            provider: 'claude',
            startedAt: 4_000,
            lastSeq: 0,
            canInterrupt: false,
            statusText: 'Running in the Claude CLI',
          }]);
        },
      ),
    );
  });
});

test('running sessions ignore registry files a crash left behind', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('stale-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('stale-session', 'claude-native-stale');

    await withClaudeCliRegistry(
      [
        // The process is gone: signal 0 cannot find this pid.
        { pid: 4_194_302, sessionId: 'claude-native-stale', status: 'busy', startedAt: 1_000 },
        // Alive, but waiting for input rather than producing a response.
        { pid: process.pid, sessionId: 'claude-native-idle', status: 'idle', startedAt: 2_000 },
      ],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          assert.deepEqual(await sessionsService.listRunningSessions(), []);
        },
      ),
    );
  });
});

test('a CLI turn does not duplicate a session already running a chat run', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('both-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('both-session', 'claude-native-both');
    const run = chatRunRegistry.startRun({
      appSessionId: 'both-session', provider: 'claude', providerSessionId: 'claude-native-both', connection: null, userId: null,
    });
    assert.ok(run);

    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-both', status: 'busy', startedAt: 3_000 }],
      async () => await withProviders(
        { claude: { run: async () => undefined, abort: () => false } },
        async () => {
          const sessions = await sessionsService.listRunningSessions();
          assert.equal(sessions.length, 1, 'the chat run already covers this session');
          assert.equal(sessions[0].canInterrupt, undefined, 'the interruptible chat run entry wins');
        },
      ),
    );
  });
});

test('an unreadable registry never fails the running-sessions poll', { concurrency: false }, async () => {
  await withIsolatedDatabase(async () => {
    sessionsDb.createAppSession('safe-session', 'claude', '/tmp/running-project');
    sessionsDb.assignProviderSessionId('safe-session', 'claude-native-safe');

    await withClaudeCliRegistry(
      [{ pid: process.pid, sessionId: 'claude-native-safe', status: 'busy', startedAt: 5_000 }],
      async () => {
        // A half-written file sits alongside the good one; it must be skipped
        // rather than abort the whole poll.
        await writeFile(path.join(os.homedir(), '.claude', 'sessions', 'broken.json'), '{"pid":', 'utf8');
        await withProviders(
          { claude: { run: async () => undefined, abort: () => false } },
          async () => {
            const sessions = await sessionsService.listRunningSessions();
            assert.deepEqual(sessions.map((session) => session.sessionId), ['safe-session']);
          },
        );
      },
    );
  });
});

test('sleep markers are bound to one native transcript and missing files never spawn another writer', async () => {
  await withIsolatedDatabase(async () => {
    const native = randomUUID();
    const id = sessionsDb.createSession(native, 'codex', os.tmpdir(), 'Sleep test', undefined, undefined, '/missing/' + native + '.jsonl');
    const key = 'terminal-power:' + id;
    appConfigDb.set(key, 'sleep:' + randomUUID());
    assert.equal(sessionsService.getSessionDetailsById(id).terminalSleeping, undefined);
    appConfigDb.set(key, 'sleep:' + native);
    assert.equal(sessionsService.getSessionDetailsById(id).terminalSleeping, true);
    await assert.rejects(terminalResources.change(id, 'wake'), { code: 'TERMINAL_PROTECTED' });
    await assert.rejects(terminalResources.change(id, 'sleep'), { code: 'TERMINAL_PROTECTED' });
    assert.equal(appConfigDb.get(key), 'sleep:' + native);
    assert.equal(sessionsService.getSessionDetailsById(id).terminalActive, false);
  });
});
