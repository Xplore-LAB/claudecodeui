import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { CodexSessionSynchronizer } from '@/modules/providers/list/codex/codex-session-synchronizer.provider.js';
import { CodexSessionsProvider, parseCodexExecScript, readCodexMemoryCitations } from '@/modules/providers/list/codex/codex-sessions.provider.js';
import { searchConversations } from '@/modules/providers/services/session-conversations-search.service.js';

test('Codex normalization retains DSH Go tool view metadata', () => {
  const provider = new CodexSessionsProvider();
  const view = { type: 'text', text: 'Plugin result' };
  const meta = { 'dsh-go/view': view, unrelated: true };
  const live = provider.normalizeMessage({
    type: 'item', itemType: 'mcp_tool_call', itemId: 'tool', status: 'completed',
    result: { content: [], _meta: meta },
  }, null);
  const result = live.find(row => row.kind === 'tool_result');
  assert.deepEqual(result?.toolResultMeta, { 'dsh-go/view': view });
});

const patchHomeDir = (nextHomeDir: string) => {
  const original = os.homedir;
  (os as any).homedir = () => nextHomeDir;
  return () => {
    (os as any).homedir = original;
  };
};

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'codex-provider-db-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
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

/**
 * Writes one Codex rollout transcript. `firstUserMessage` mirrors the
 * `event_msg`/`user_message` payload the runtime records for the prompt the
 * user typed; omitting it produces a transcript with no user turn.
 */
const writeCodexTranscript = async (
  homeDir: string,
  codexSessionId: string,
  workspacePath: string,
  firstUserMessage?: string,
): Promise<string> => {
  const sessionsDir = path.join(homeDir, '.codex', 'sessions', '2026', '07', '07');
  await mkdir(sessionsDir, { recursive: true });

  const lines: string[] = [
    JSON.stringify({ type: 'session_meta', payload: { id: codexSessionId, cwd: workspacePath } }),
  ];
  if (firstUserMessage !== undefined) {
    lines.push(JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: firstUserMessage } }));
  }

  const filePath = path.join(sessionsDir, `rollout-${codexSessionId}.jsonl`);
  await writeFile(filePath, `${lines.join('\n')}\n`, 'utf8');
  return filePath;
};

test('Codex history restores native tool views from result metadata, including after pagination', { concurrency: false }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'codex-native-tool-view-'));
  const restoreHome = patchHomeDir(home);
  try {
    const workspace = path.join(home, 'workspace');
    await mkdir(workspace);
    const providerId = 'native-tool-view';
    const rollout = await writeCodexTranscript(home, providerId, workspace, 'Verify the example tool');
    const view = { type: 'metric', label: 'Verified', value: 17 };
    const output = [
      { type: 'function_call', call_id: 'plain', name: 'mcp__fixture__tool', arguments: '{}' },
      { type: 'function_call_output', call_id: 'plain', output: JSON.stringify({ _meta: { 'dsh-go/view': view } }) },
    ].map(payload => JSON.stringify({ type: 'response_item', timestamp: '2026-07-07T12:00:00Z', payload }));
    output.unshift(JSON.stringify({
      type: 'event_msg', timestamp: '2026-07-07T12:00:00Z',
      payload: {
        type: 'item_completed',
        item: {
          type: 'McpToolCall', id: 'native', status: 'completed',
          server: 'fixture', tool: 'tool', arguments: {},
          result: { content: [{ type: 'text', text: 'Raw result' }], _meta: { 'dsh-go/view': view } },
        },
      },
    }));
    await writeFile(rollout, (await readFile(rollout, 'utf8')) + output.join('\n') + '\n');
    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-native-view', 'codex', workspace);
      sessionsDb.assignProviderSessionId('app-native-view', providerId);
      await new CodexSessionSynchronizer().synchronize();
      const provider = new CodexSessionsProvider();
      const recent = await provider.fetchHistory('app-native-view', { limit: 2 });
      const earlier = await provider.fetchHistory('app-native-view', { limit: 2, offset: 2 });
      const native = earlier.messages.find(row => row.kind === 'tool_use' && row.toolId === 'native');
      assert.ok(native);
      assert.deepEqual(native?.toolResult?.toolResultMeta, { 'dsh-go/view': view });
      assert.equal(native?.toolResult?.content, 'Raw result');
      const plain = recent.messages.find(row => row.toolId === 'plain');
      assert.ok(plain);
      assert.equal(plain.toolResult?.toolResultMeta, undefined);
    });
  } finally {
    restoreHome();
    await rm(home, { recursive: true, force: true });
  }
});

test('Codex synchronizer preserves the title assigned when CloudCLI creates a session', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-app-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    await writeCodexTranscript(tempRoot, 'codex-app-1', workspacePath, 'Provider transcript title must not win');
    await withIsolatedDatabase(async () => {
      // The app allocates its own id and later maps the provider id onto it,
      // exactly as a message sent from cloudcli does.
      sessionsDb.createAppSession('app-1', 'codex', workspacePath, 'Fix the login redirect');
      sessionsDb.assignProviderSessionId('app-1', 'codex-app-1');

      const synchronizer = new CodexSessionSynchronizer();
      await synchronizer.synchronize();

      assert.equal(sessionsDb.getSessionById('app-1')?.custom_name, 'Fix the login redirect');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex catches up a missed write to an existing rollout behind the scan cursor', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'codex-missed-write-'));
  const restoreHomeDir = patchHomeDir(root);
  try {
    const old = await writeCodexTranscript(root, 'resumed', root);
    const archived = await writeCodexTranscript(root, 'archived', root);
    const initial = new Date('2025-01-01T00:00:00Z');
    await utimes(old, initial, initial);
    await utimes(archived, initial, initial);
    await withIsolatedDatabase(async () => {
      const sync = new CodexSessionSynchronizer();
      await sync.synchronize();
      sessionsDb.updateSessionIsArchived('archived', true);
      const resumed = new Date('2025-02-01T00:00:00Z');
      await utimes(old, resumed, resumed);
      await utimes(archived, resumed, resumed);
      const cursor = new Date('2100-01-01');
      assert.equal(await sync.synchronize(cursor), 1);
      assert.equal(sessionsDb.getSessionById('resumed')?.updated_at, (await stat(old)).mtime.toISOString());
      assert.ok(sessionsDb.getSessionById('archived')?.isArchived);
      assert.equal(await sync.synchronize(cursor), 0);
    });
  } finally {
    restoreHomeDir();
    await rm(root, { recursive: true, force: true });
  }
});

test('Codex native names override stale app titles and refresh without rollout changes', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-native-names-'));
  const restoreHomeDir = patchHomeDir(tempRoot);
  let nativeDb: Database.Database | undefined;
  try {
    const workspace = path.join(tempRoot, 'workspace');
    const file = await writeCodexTranscript(tempRoot, 'native-named', workspace);
    nativeDb = new Database(path.join(tempRoot, '.codex', 'state_5.sqlite'));
    nativeDb.pragma('journal_mode = WAL');
    nativeDb.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT)');
    const exactName = `原生名称  保留间距 ${'完整标题'.repeat(40)}`;
    nativeDb.prepare('INSERT INTO threads VALUES (?, ?, ?)').run('native-named', exactName, 'Native prompt title');
    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-native-name', 'codex', workspace, 'Untitled Codex Session');
      sessionsDb.assignProviderSessionId('app-native-name', 'native-named');
      const synchronizer = new CodexSessionSynchronizer();
      await synchronizer.synchronizeFile(file);
      assert.equal(sessionsDb.getSessionById('app-native-name')?.custom_name, exactName);
      nativeDb!.prepare('UPDATE threads SET name = ? WHERE id = ?').run('Codex 重命名后的标题', 'native-named');
      await synchronizer.synchronize(new Date('2100-01-01'));
      assert.equal(sessionsDb.getSessionById('app-native-name')?.custom_name, 'Codex 重命名后的标题');
      sessionsDb.updateSessionIsArchived('app-native-name', true);
      nativeDb!.prepare('UPDATE threads SET name = ?').run('归档会话新名称');
      await synchronizer.synchronize(new Date('2100-01-01'));
      assert.equal(sessionsDb.getSessionById('app-native-name')?.custom_name, '归档会话新名称');
    });
  } finally {
    nativeDb?.close(); restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex uses native title fallback and the latest valid legacy rename, never an assistant answer', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-title-fallback-'));
  const restoreHomeDir = patchHomeDir(tempRoot);
  let nativeDb: Database.Database | undefined;
  try {
    const workspace = path.join(tempRoot, 'workspace');
    const file = await writeCodexTranscript(tempRoot, 'native-fallback', workspace);
    await writeFile(file, `${await readFile(file, 'utf8')}${JSON.stringify({
      type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Not a session title' },
    })}\n`);
    nativeDb = new Database(path.join(tempRoot, '.codex', 'state_5.sqlite'));
    nativeDb.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT)');
    nativeDb.prepare('INSERT INTO threads VALUES (?, ?)').run('native-fallback', 'Codex 原生默认标题');
    await writeCodexTranscript(tempRoot, 'legacy-renamed', workspace);
    await writeFile(path.join(tempRoot, '.codex', 'session_index.jsonl'), [
      JSON.stringify({ id: 'legacy-renamed', thread_name: 'Old title' }),
      'malformed line',
      JSON.stringify({ id: 'legacy-renamed', thread_name: 'Latest Codex title' }),
      '{"partial":',
    ].join('\n'));
    await withIsolatedDatabase(async () => {
      await new CodexSessionSynchronizer().synchronize();
      assert.equal(sessionsDb.getSessionById('native-fallback')?.custom_name, 'Codex 原生默认标题');
      assert.equal(sessionsDb.getSessionById('legacy-renamed')?.custom_name, 'Latest Codex title');
    });
  } finally {
    nativeDb?.close(); restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex synchronizer skips sub-agent rollout files', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-subagent-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    // Codex >=0.144 spawn_agent threads write their own rollout files into the
    // same sessions tree, marked via thread_source/source in session_meta.
    const sessionsDir = path.join(tempRoot, '.codex', 'sessions', '2026', '07', '07');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(
      path.join(sessionsDir, 'rollout-codex-subagent-1.jsonl'),
      `${JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'codex-subagent-1',
          cwd: workspacePath,
          thread_source: 'subagent',
          parent_thread_id: 'codex-parent-1',
          source: { subagent: { thread_spawn: { parent_thread_id: 'codex-parent-1', depth: 1 } } },
        },
      })}\n`,
      'utf8'
    );
    await writeCodexTranscript(tempRoot, 'codex-parent-1', workspacePath);

    await withIsolatedDatabase(async () => {
      const synchronizer = new CodexSessionSynchronizer();
      const processed = await synchronizer.synchronize();

      assert.equal(processed, 1);
      assert.ok(sessionsDb.getSessionById('codex-parent-1'));
      assert.equal(sessionsDb.getSessionById('codex-subagent-1'), null);
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex synchronizer leaves indexed sessions untitled when no name is available', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-session-sync-indexed-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    // A CLI-created session has no app row; its first user message must NOT be
    // used as the title, preserving the existing indexing behavior.
    await writeCodexTranscript(tempRoot, 'codex-indexed-1', workspacePath, 'This prompt should be ignored');
    await withIsolatedDatabase(async () => {
      const synchronizer = new CodexSessionSynchronizer();
      await synchronizer.synchronize();

      assert.equal(sessionsDb.getSessionById('codex-indexed-1')?.custom_name, 'Untitled Codex Session');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history translates wrapped exec scripts into the tools they ran', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-exec-history-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-exec-1';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);
    // Every shape Codex's "code mode" emits. Only a wrapper nothing recognizes
    // may stay labelled `exec`; the rest must name the work they performed.
    const wrappedCalls = [
      {
        callId: 'shell-command-1',
        input: 'const cmds = ["echo one", "echo two"]; await Promise.all(cmds.map(command => tools.shell_command({ command })));',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'echo one\necho two' }),
      },
      {
        callId: 'json-shell-command-1',
        input: 'const r = await tools.shell_command({"command":"Get-Content -Raw README.md","workdir":"C:\\\\workspace","timeout_ms":10000}); text(r)',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'Get-Content -Raw README.md' }),
      },
      {
        callId: 'exec-command-1',
        input: 'await tools.exec_command({"cmd":"npm test","workdir":"/repo","yield_time_ms":10000});',
        expectedToolName: 'Bash',
        expectedToolInput: JSON.stringify({ command: 'npm test' }),
      },
      {
        callId: 'web-run-1',
        input: 'await tools.web__run({ search_query: [{ q: "Codex" }, { q: "rollout format" }] });',
        expectedToolName: 'WebSearch',
        expectedToolInput: JSON.stringify({ query: 'Codex | rollout format' }),
      },
      {
        callId: 'unknown-1',
        input: 'await tools.unknown_wrapper({ value: true });',
        expectedToolName: 'exec',
        expectedToolInput: 'await tools.unknown_wrapper({ value: true });',
      },
    ];
    const transcriptLines = [
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
    ];
    for (const call of wrappedCalls) {
      transcriptLines.push(
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call', name: 'exec', call_id: call.callId, input: call.input },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: call.callId, output: `result:${call.callId}` },
        }),
      );
    }
    await writeFile(transcriptPath, `${transcriptLines.join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-exec-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-exec-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-exec-1');
      const toolUses = history.messages.filter((message) => message.kind === 'tool_use');
      const toolUsesById = new Map(toolUses.map((message) => [message.toolId, message]));

      assert.equal(toolUses.length, wrappedCalls.length);
      for (const call of wrappedCalls) {
        const toolUse = toolUsesById.get(call.callId);
        assert.ok(toolUse, `missing row for ${call.callId}`);
        assert.equal(toolUse.toolName, call.expectedToolName);
        assert.equal(toolUse.toolInput, call.expectedToolInput);
        assert.equal(toolUse.toolResult?.content, `result:${call.callId}`);
      }
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history strips the sandbox envelopes from shell output', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-exec-output-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-output-1';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);
    await writeFile(transcriptPath, `${[
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          name: 'exec',
          call_id: 'failing-1',
          input: 'await tools.shell_command({ command: "npm test" });',
        },
      }),
      // Codex nests two report headers: one for the sandbox script and one for
      // the command it ran. Neither belongs in a chat transcript.
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'custom_tool_call_output',
          call_id: 'failing-1',
          output: [
            { type: 'input_text', text: 'Script failed\nWall time 1.2 seconds\nOutput:\n' },
            { type: 'input_text', text: 'Script error:\nExit code: 1\nWall time: 1.1 seconds\nOutput:\n1 test failed\n' },
          ],
        },
      }),
    ].join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-output-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-output-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-output-1');
      const bash = history.messages.find((message) => message.kind === 'tool_use');

      assert.equal(bash?.toolName, 'Bash');
      assert.equal(bash?.toolResult?.content, '1 test failed\n');
      assert.equal(bash?.toolResult?.isError, true, 'a non-zero exit code must mark the row failed');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history renders one file row per patched file, from the applied diff', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-patch-history-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-patch-1';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);
    const patch = [
      '*** Begin Patch',
      '*** Update File: /repo/a.ts',
      '@@',
      '-const a = 1;',
      '+const a = 2;',
      '*** Update File: /repo/b.ts',
      '@@',
      '-const b = 1;',
      '+const b = 2;',
      '*** End Patch',
    ].join('\n');

    await writeFile(transcriptPath, `${[
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'patch-1', input: patch },
      }),
      // The out-of-band report carries the real diffs, keyed by path in an
      // order that does not follow the patch body.
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'patch_apply_end',
          call_id: 'patch-1',
          success: true,
          changes: {
            '/repo/b.ts': { type: 'update', unified_diff: '@@\n-const b = 1;\n+const b = 22;\n' },
            '/repo/a.ts': { type: 'update', unified_diff: '@@\n-const a = 1;\n+const a = 22;\n' },
          },
        },
      }),
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'patch-1', output: '{}' },
      }),
    ].join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-patch-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-patch-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-patch-1');
      const edits = history.messages.filter((message) => message.kind === 'tool_use');

      assert.equal(edits.length, 2, 'the patch must not be rendered twice');
      const byPath = new Map(edits.map((edit) => {
        const input = JSON.parse(String(edit.toolInput)) as { file_path: string; new_string: string };
        return [input.file_path, { edit, input }];
      }));

      assert.equal(byPath.get('/repo/a.ts')?.edit.toolName, 'Edit');
      // The applied diff wins over the one reconstructed from the call input,
      // and it must land on the row for its own file.
      assert.equal(byPath.get('/repo/a.ts')?.input.new_string, 'const a = 22;');
      assert.equal(byPath.get('/repo/b.ts')?.input.new_string, 'const b = 22;');
      for (const edit of edits) {
        assert.equal(edit.toolResult?.isError, false, 'a successful patch must resolve its row');
      }
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history attaches a spawned agent\'s own transcript to the Task row', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-subagent-history-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-parent-2';
    const agentThreadId = 'codex-agent-thread-2';
    const transcriptPath = await writeCodexTranscript(tempRoot, providerSessionId, workspacePath);

    await writeFile(transcriptPath, `${[
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'spawn_agent',
          call_id: 'spawn-1',
          arguments: JSON.stringify({ task_name: 'test_agent_1' }),
        },
      }),
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'sub_agent_activity',
          kind: 'started',
          event_id: 'spawn-1',
          agent_thread_id: agentThreadId,
          agent_path: '/root/test_agent_1',
        },
      }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'agent_message',
          author: '/root/test_agent_1',
          content: [{ type: 'input_text', text: 'Message Type: FINAL_ANSWER\nSender: /root/test_agent_1\nPayload:\nAll done.' }],
        },
      }),
    ].join('\n')}\n`, 'utf8');

    // Codex writes a spawned agent's rollout next to its parent's, named after
    // the agent thread id.
    await writeFile(
      path.join(path.dirname(transcriptPath), `rollout-2026-07-07T00-00-00-${agentThreadId}.jsonl`),
      `${[
        JSON.stringify({
          type: 'session_meta',
          payload: { id: agentThreadId, cwd: workspacePath, thread_source: 'subagent', agent_nickname: 'Hegel' },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: {
            type: 'custom_tool_call',
            name: 'exec',
            call_id: 'agent-call-1',
            input: 'await tools.shell_command({ command: "ls" });',
          },
        }),
        JSON.stringify({
          type: 'response_item',
          payload: { type: 'custom_tool_call_output', call_id: 'agent-call-1', output: 'Exit code: 0\nOutput:\nREADME.md\n' },
        }),
      ].join('\n')}\n`,
      'utf8',
    );

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-parent-2', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-parent-2', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-parent-2');
      const task = history.messages.find((message) => message.kind === 'tool_use' && message.toolName === 'Task');

      assert.ok(task, 'a spawned agent must produce a Task row');
      assert.equal(task.subagent?.id, agentThreadId);
      assert.equal(task.subagent?.name, 'Hegel');
      assert.equal(task.subagent?.status, 'completed');
      assert.equal(task.toolResult?.content, 'All done.');

      // The agent's own shell call is translated exactly like the parent's.
      assert.equal(task.subagentTools?.length, 1);
      assert.equal(task.subagentTools?.[0].kind, 'tool');
      assert.equal(task.subagentTools?.[0].toolName, 'Bash');
      assert.equal(task.subagentTools?.[0].toolResult?.content, 'README.md\n');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('paginated Codex history combines delivered agent messages and child tool output', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-agent-activity-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  const entry = (second: string, type: string, payload: Record<string, unknown>) => ({
    timestamp: `2026-07-07T00:00:${second}.000Z`, type, payload,
  });
  const agentMessage = (second: string, name: string, messageType: string, text: string) => entry(second, 'response_item', {
    type: 'agent_message', author: name,
    content: [{ type: 'input_text', text: `Message Type: ${messageType}\nSender: ${name}\nPayload:\n${text}` }],
  });

  try {
    const parentId = 'paginated-agent-parent';
    const agentId = 'paginated-agent-child';
    const name = '/root/verify_total';
    const transcriptPath = await writeCodexTranscript(tempRoot, parentId, workspacePath);
    const rows = [
      entry('00', 'session_meta', { id: parentId, cwd: workspacePath }),
      entry('01', 'response_item', {
        type: 'function_call', name: 'spawn_agent', call_id: 'verify-spawn',
        arguments: JSON.stringify({ task_name: 'verify_total', message: 'gAAAAA-opaque-payload' }),
      }),
      entry('02', 'event_msg', {
        type: 'item_completed', item: {
          type: 'SubAgentActivity', kind: 'started', id: 'verify-spawn', agent_thread_id: agentId, agent_path: name,
          model: 'test-model',
        },
      }),
      agentMessage('03', name, 'MESSAGE', 'Checking the sum.'),
      entry('05', 'response_item', {
        type: 'agent_message', author: name, content: [
          { type: 'input_text', text: `Message Type: MESSAGE\nSender: ${name}\nPayload:\n` },
          { type: 'encrypted_content', encrypted_content: 'gAAAAA-opaque-payload' },
        ],
      }),
      agentMessage('06', name, 'FINAL_ANSWER', 'Verified: 1901.'),
      agentMessage('07', '/root/resumed_agent', 'MESSAGE', 'Reports progress without a child file.'),
    ];
    await writeFile(transcriptPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

    const childRows = [
      entry('02', 'session_meta', { id: agentId, cwd: workspacePath, thread_source: 'subagent' }),
      entry('03', 'response_item', {
        type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking the sum.' }],
      }),
      entry('03', 'response_item', { type: 'function_call', name: 'send_message', call_id: 'send', arguments: 'gAAAAA-opaque-payload' }),
      entry('04', 'response_item', { type: 'custom_tool_call', name: 'exec', call_id: 'script', input: 'text(37 * 48 + 125);' }),
      entry('05', 'response_item', { type: 'custom_tool_call_output', call_id: 'script', output: '1901' }),
      entry('06', 'response_item', {
        type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Verified: 1901.' }],
      }),
    ];
    const childPath = path.join(path.dirname(transcriptPath), `rollout-2026-07-07T00-00-00-${agentId}.jsonl`);
    await writeFile(childPath, `${childRows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-paginated-agent', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-paginated-agent', parentId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-paginated-agent');
      const task = history.messages.find((message) => message.kind === 'tool_use' && message.toolId === 'verify-spawn');
      assert.equal(task?.subagent?.id, agentId);
      assert.equal(task?.subagent?.model, 'test-model');
      assert.equal(task?.subagent?.status, 'completed');
      assert.equal(task?.toolResult?.content, 'Verified: 1901.');
      assert.equal(task?.subagent?.activityCount, 3);
      assert.deepEqual(task?.subagentTools?.map((activity) => [activity.kind, activity.content ?? activity.toolName]), [
        ['update', 'Checking the sum.'], ['tool', 'exec'], ['update', undefined],
      ]);
      assert.equal(task?.subagentTools?.[1].toolResult?.content, '1901');
      assert.doesNotMatch(JSON.stringify(task), /gAAAAA-opaque-payload/);

      const resumed = history.messages.find((message) => message.subagent?.name === 'resumed_agent');
      assert.equal(resumed?.subagent?.status, 'running');
      assert.equal(resumed?.subagentTools?.[0].content, 'Reports progress without a child file.');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex memory citations are lifted out of the reply they trail', () => {
  const reply = [
    'Here is the answer.',
    '',
    '<oai-mem-citation>',
    '<citation_entries>',
    'MEMORY.md:137-142|note=[used verified container provisioning details]',
    'notes/deploy.md:4-9',
    '</citation_entries>',
    '<rollout_ids>',
    '019eda6d-c2f7-70c1-8b42-bf03c44a1f35',
    '</rollout_ids>',
    '</oai-mem-citation>',
  ].join('\n');

  const { text, memoryCitations } = readCodexMemoryCitations(reply);

  assert.equal(text, 'Here is the answer.');
  assert.deepEqual(memoryCitations, [
    { source: 'MEMORY.md:137-142', note: 'used verified container provisioning details' },
    { source: 'notes/deploy.md:4-9' },
  ]);
});

test('a plan followed by a memory citation is still recognized as a plan', async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-plan-citation-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-plan-citation-1';
    const sessionsDir = path.join(tempRoot, '.codex', 'sessions', '2026', '07', '07');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(path.join(sessionsDir, `rollout-${providerSessionId}.jsonl`), `${[
      JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }),
      JSON.stringify({
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          id: 'plan-1',
          content: [{
            type: 'output_text',
            text: '<proposed_plan>\n# Ship it\n</proposed_plan>\n\n<oai-mem-citation>\n<citation_entries>\nMEMORY.md:1-2|note=[prior deploy steps]\n</citation_entries>\n</oai-mem-citation>',
          }],
        },
      }),
    ].join('\n')}\n`, 'utf8');

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-plan-citation-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-plan-citation-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-plan-citation-1');
      const plan = history.messages.find((message) => message.toolName === 'ExitPlanMode');

      assert.ok(plan, 'the trailing citation block must not hide the plan envelope');
      assert.equal(JSON.parse(String(plan.toolInput)).plan, '# Ship it');
      assert.deepEqual(plan.memoryCitations, [{ source: 'MEMORY.md:1-2', note: 'prior deploy steps' }]);
      assert.ok(
        !history.messages.some((message) => JSON.stringify(message).includes('oai-mem-citation')),
        'no transcript row may still carry the raw citation markup',
      );
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('an exec script that updates the plan yields the steps it set', () => {
  const operations = parseCodexExecScript([
    'const p = await tools.update_plan({plan:[',
    '  {step:"Confirm the current workspace",status:"completed"},',
    '  {step:"Check the Git working-tree status",status:"in_progress"},',
    '  {step:"Identify the project",status:"pending"}',
    ']});',
    'text(p);',
  ].join('\n'));

  assert.deepEqual(operations, [{
    kind: 'plan',
    todos: [
      { content: 'Confirm the current workspace', status: 'completed' },
      { content: 'Check the Git working-tree status', status: 'in_progress' },
      { content: 'Identify the project', status: 'pending' },
    ],
  }]);
});


test('Codex history restores user prompts from typed item_completed rows', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-typed-user-history-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const restoreHomeDir = patchHomeDir(tempRoot);

  try {
    const providerSessionId = 'codex-typed-1';
    const prompt = '请定位石榴校验码“旧题”及其附件';
    const transcriptPath = path.join(tempRoot, '.codex', 'sessions', '2026', '07', '07', 'rollout-' + providerSessionId + '.jsonl');
    await mkdir(path.dirname(transcriptPath), { recursive: true });
    const lineEnd = String.fromCharCode(10);
    const typedLine = JSON.stringify({
      timestamp: '2026-09-07T17:59:17.000Z',
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        turn_id: 'typed-turn-1',
        item: {
          type: 'UserMessage',
          id: 'item-user-1',
          content: [
            { type: 'text', text: prompt, text_elements: [] },
            { type: 'local_image', path: '/tmp/prompt-picture.png', detail: null },
          ],
        },
      },
    });
    const wireUserEcho = JSON.stringify({
      timestamp: '2026-09-07T17:59:19.000Z',
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] },
    });
    await writeFile(
      transcriptPath,
      [JSON.stringify({ type: 'session_meta', payload: { id: providerSessionId, cwd: workspacePath } }), typedLine, wireUserEcho].join(lineEnd) + lineEnd,
      'utf8',
    );

    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('app-typed-1', 'codex', workspacePath);
      sessionsDb.assignProviderSessionId('app-typed-1', providerSessionId);
      await new CodexSessionSynchronizer().synchronize();

      const history = await new CodexSessionsProvider().fetchHistory('app-typed-1');
      const users = history.messages.filter((message) => message.role === 'user');
      const images = users[0]?.images as Array<{ path?: string; data?: string }> | undefined;

      assert.equal(users.length, 1, 'the wire user echo must not duplicate the typed prompt');
      assert.equal(users[0]?.content, prompt);
      assert.equal(images?.[0]?.path, '/tmp/prompt-picture.png');

      const search = await searchConversations('石榴校验码“旧题”');
      assert.equal(search.totalMatches, 1);
      assert.equal(search.titleResults.length, 0);
      assert.equal(search.results[0]?.sessions[0]?.sessionId, 'app-typed-1');
      assert.equal(search.results[0]?.sessions[0]?.matches[0]?.timestamp, '2026-09-07T17:59:17.000Z');
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex terminal originator maps its native transcript to the app session without duplicates', { concurrency: false }, async () => {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-sync-'));
  const workspacePath = path.join(tempRoot, 'workspace');
  await mkdir(workspacePath, { recursive: true });
  const alias = path.join(tempRoot, 'workspace-alias');
  await symlink(workspacePath, alias, 'dir');
  const restoreHomeDir = patchHomeDir(tempRoot);
  try {
    const transcript = await writeCodexTranscript(tempRoot, 'native-terminal-thread', workspacePath);
    await writeFile(transcript, `${JSON.stringify({ type: 'session_meta', payload: {
      id: 'native-terminal-thread', cwd: workspacePath, originator: 'cloudcli-terminal:terminal-app-id',
    } })}\n`);
    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('terminal-app-id', 'codex', alias, 'Terminal session');
      sessionsDb.assignProviderSessionId('terminal-app-id', 'terminal-app-id');
      sessionsDb.createSession('native-terminal-thread', 'codex', workspacePath, 'Indexed transcript', undefined, undefined, transcript);
      await new CodexSessionSynchronizer().synchronize();
      assert.equal(sessionsDb.getSessionById('terminal-app-id')?.provider_session_id, 'native-terminal-thread');
      assert.equal(sessionsDb.getSessionById('native-terminal-thread'), null);
      assert.equal(sessionsDb.getSessionById('terminal-app-id')?.project_path, alias);
      assert.equal(sessionsDb.getSessionById('terminal-app-id')?.jsonl_path, transcript);
      await new CodexSessionSynchronizer().synchronizeFile(transcript);
      assert.equal(sessionsDb.getSessionById('terminal-app-id')?.project_path, alias);
    });
  } finally {
    restoreHomeDir();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test('Codex history recovers completion-only replies and displays native completion errors', { concurrency: false }, async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'codex-turn-completion-'));
  const restoreHome = patchHomeDir(home);
  try {
    const workspace = path.join(home, 'workspace');
    await mkdir(workspace);
    const providerId = 'completion-rows';
    const rollout = await writeCodexTranscript(home, providerId, workspace);
    const events = [
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'one' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'First request' } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'one', last_agent_message: 'Only in completion' } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'two' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'Second request' } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Already recorded' }] } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'two', last_agent_message: 'Already recorded' } },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'three' } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'Third request' } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'three', error: { message: 'Usage limit exceeded.' } } },
    ];
    const rows = events.map((event, index) => JSON.stringify({ ...event, timestamp: new Date(Date.UTC(2026, 6, 7, 12, 0, index)).toISOString() }));
    await writeFile(rollout, (await readFile(rollout, 'utf8')) + rows.join('\n') + '\n');
    await withIsolatedDatabase(async () => {
      sessionsDb.createAppSession('completion-fixture', 'codex', workspace);
      sessionsDb.assignProviderSessionId('completion-fixture', providerId);
      await new CodexSessionSynchronizer().synchronize();
      const history = await new CodexSessionsProvider().fetchHistory('completion-fixture');
      assert.deepEqual(history.messages.filter(row => row.role === 'assistant' || row.kind === 'error')
        .map(row => [row.kind, row.content]), [
        ['text', 'Only in completion'],
        ['text', 'Already recorded'],
        ['error', 'Usage limit exceeded.'],
      ]);
    });
  } finally {
    restoreHome();
    await rm(home, { recursive: true, force: true });
  }
});
