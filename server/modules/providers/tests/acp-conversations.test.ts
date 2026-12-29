import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import {
  acpRuntime,
  getAcpCurrentActiveModel,
  getAcpSupportedModels,
  resetAcpModelsCache,
} from '@/modules/providers/list/acp/acp-runtime.provider.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type { NormalizedMessage, ProviderRuntimeContext } from '@/shared/types.js';

test('ACP agents create independent app sessions and resume with saved transcript and approvals', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-acp-tests-'));
  const previousHome = process.env.HOME;
  const previousDbPath = process.env.DATABASE_PATH;
  const previousAgents = process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE;
  const previousScope = process.env.CLOUDCLI_SESSION_PROVIDER;
  closeConnection();
  process.env.HOME = directory;
  process.env.DATABASE_PATH = path.join(directory, 'app.db');
  process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = path.join(directory, 'agents.json');
  process.env.CLOUDCLI_SESSION_PROVIDER = 'codex';
  const fixture = path.join(directory, 'agent.cjs');
  const trace = path.join(directory, 'trace.jsonl');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    await writeFile(process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE, JSON.stringify([
      { id: 'first-fixture', label: 'First Fixture', protocol: 'acp', command: process.execPath, args: [fixture, trace, 'first'] },
      { id: 'second-fixture', label: 'Second Fixture', protocol: 'acp', command: process.execPath, args: [fixture, trace, 'second'] },
    ]));
    await writeFile(fixture, `
      const fs = require('node:fs');
      const [trace, name] = process.argv.slice(2);
      const out = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
      const update = (sessionId, update) => out({ method: 'session/update', params: { sessionId, update } });
      let prompt;
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const req = JSON.parse(line);
        const params = req.params || {};
        fs.appendFileSync(trace, JSON.stringify({ name, method: req.method, sessionId: params.sessionId, reply: req.result }) + '\\n');
        let result = {};
        if (req.method === 'initialize') result = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } };
        if (req.method === 'session/new') result = { sessionId: 'native-id' };
        if (req.method === 'session/resume' && params.sessionId !== 'native-id') throw new Error('Incorrect native ID');
        if (req.method === 'session/prompt') {
          prompt = req;
          out({ id: 'permission-1', method: 'session/request_permission', params: {
            sessionId: params.sessionId, toolCall: { title: 'Read fixture' },
            options: [{ kind: 'allow_once', optionId: 'one-time' }, { kind: 'allow_always', optionId: 'permanent' }],
          } });
          return;
        }
        if (req.id === 'permission-1') {
          if (req.result?.outcome.optionId !== 'one-time') throw new Error('Expected one-time approval');
          if (name === 'first') {
            const report = (event) => update(prompt.params.sessionId, event);
            report({ sessionUpdate: 'plan', entries: [{ content: 'Run the probe', status: 'in_progress' }] });
            report({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking ' } });
            report({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'the shell.' } });
            report({ sessionUpdate: 'tool_call', toolCallId: 'shell-1', kind: 'execute', title: 'Run probe', status: 'in_progress',
              rawInput: { CommandLine: 'printf probe', toolSummary: 'Print a test marker' } });
            report({ sessionUpdate: 'tool_call_update', toolCallId: 'shell-1',
              content: [{ type: 'content', content: { type: 'text', text: 'prob' } }] });
            report({ sessionUpdate: 'tool_call_update', toolCallId: 'shell-1', status: 'completed',
              rawOutput: { output: 'probe', exit_code: 0 } });
            report({ sessionUpdate: 'tool_call', toolCallId: 'shell-2', kind: 'execute', status: 'in_progress',
              rawInput: { CommandLine: 'false' } });
            report({ sessionUpdate: 'tool_call_update', toolCallId: 'shell-2', status: 'completed',
              rawOutput: { output: '', exit_code: 1 } });
            report({ sessionUpdate: 'plan', entries: [{ content: 'Run the probe', status: 'completed' }] });
          }
          update(prompt.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply ' } });
          update(prompt.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: name } });
          out({ id: prompt.id, result: { stopReason: 'end_turn' } });
          return;
        }
        out({ id: req.id, result });
      });
    `);
    await initializeDatabase();
    assert.throws(() => sessionsService.createAppSession('acp', directory, '', 'missing'));
    const first = sessionsService.createAppSession('acp', directory, '', 'first-fixture');
    const second = sessionsService.createAppSession('acp', directory, '', 'second-fixture');
    assert.equal(sessionsService.getSessionDetailsById(first.sessionId).agentId, 'first-fixture');
    assert.equal(sessionsService.getSessionDetailsById(second.sessionId).agentId, 'second-fixture');
    assert.equal(sessionsService.getSessionDetailsById(second.sessionId).canRestoreInWorkspace, true);
    const recent = sessionsService.listRecentSessions(10, 0);
    assert.equal(recent.total, 2);
    assert.equal(recent.conversations.find((item) => item.sessionId === first.sessionId)?.agentId, 'first-fixture');

    const send = async (sessionId: string, text: string) => {
      const events: NormalizedMessage[] = [];
      await acpRuntime.run(text, { sessionId }, { send(event) {
        const message = event as NormalizedMessage;
        events.push(message);
        if (message.kind === 'permission_request') {
          assert.equal(message.sessionId, sessionId);
          acpRuntime.permissions?.resolve(message.requestId!, { allow: true });
        }
      } }, {} as ProviderRuntimeContext);
      assert.equal(events.filter((message) => message.kind === 'complete' && message.success).length, 1);
      assert.equal(events.filter((message) => message.kind === 'stream_delta').length, 2);
      return events;
    };
    const firstEvents = await send(first.sessionId, 'First prompt');
    await send(second.sessionId, 'Second prompt');
    const resumedEvents = await send(first.sessionId, 'Continue first');
    const livePlan = firstEvents.filter(({ toolName }) => toolName === 'TodoWrite');
    assert.equal(new Set(livePlan.map(({ id }) => id)).size, 1);
    assert.deepEqual(livePlan.map(({ toolInput }) => toolInput), [
      { todos: [{ content: 'Run the probe', status: 'in_progress' }] },
      { todos: [{ content: 'Run the probe', status: 'completed' }] },
    ]);
    const bashEvents = (events: NormalizedMessage[]) => events.filter((message) => message.toolName === 'Bash');
    const shell = bashEvents(firstEvents);
    assert.deepEqual(shell.map(({ status, toolResult }) => [status, toolResult]), [
      ['in_progress', undefined],
      ['in_progress', { content: 'prob', isError: false }],
      ['completed', { content: 'probe', isError: false }],
      ['in_progress', undefined],
      ['failed', { content: 'Exit code: 1', isError: true }],
    ]);
    assert.deepEqual(shell[0].toolInput, { command: 'printf probe', description: 'Print a test marker' });
    assert.ok(shell.slice(0, 3).every(({ id, timestamp }) => id === shell[0].id && timestamp === shell[0].timestamp));
    assert.notEqual(bashEvents(resumedEvents)[0].id, shell[0].id);
    const liveThought = firstEvents.filter(({ kind }) => kind === 'thinking');
    assert.equal(liveThought[0].content, 'Checking ');
    assert.equal(liveThought[0].status, 'in_progress');
    assert.equal(liveThought.at(-1)?.content, 'Checking the shell.');
    assert.equal(liveThought.at(-1)?.status, 'completed');
    assert.ok(liveThought.every(row => row.id === liveThought[0].id && row.timestamp === liveThought[0].timestamp));
    assert.ok(firstEvents.indexOf(liveThought[0]) < firstEvents.indexOf(shell[0]));
    const traceEntries = (await readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(traceEntries.filter(({ method }) => method === 'session/new').map(({ name }) => name), ['first', 'second']);
    assert.deepEqual(traceEntries.filter(({ method }) => method === 'session/resume').map(({ name, sessionId }) => ({ name, sessionId })),
      [{ name: 'first', sessionId: 'native-id' }]);
    assert.notEqual(sessionsDb.getSessionById(first.sessionId)?.provider_session_id, sessionsDb.getSessionById(second.sessionId)?.provider_session_id);
    const history = await sessionsService.fetchHistory(first.sessionId);
    assert.deepEqual(history.messages.filter(({ kind }) => kind === 'text').map(({ role, content }) => ({ role, content })), [
      { role: 'user', content: 'First prompt' }, { role: 'assistant', content: 'Reply first' },
      { role: 'user', content: 'Continue first' }, { role: 'assistant', content: 'Reply first' },
    ]);
    assert.deepEqual(history.messages.map(({ kind, toolName }) => toolName ?? kind), [
      'text', 'TodoWrite', 'thinking', 'Bash', 'Bash', 'text', 'status',
      'text', 'TodoWrite', 'thinking', 'Bash', 'Bash', 'text', 'status',
    ]);
    assert.deepEqual(bashEvents(history.messages).map(({ status }) => status), ['completed', 'failed', 'completed', 'failed']);
    assert.equal(history.messages.at(-1)?.status, 'acp_turn_completed');

    const transcript = sessionsDb.getSessionById(first.sessionId)?.jsonl_path;
    assert.ok(transcript);
    const base = { provider: 'acp', sessionId: first.sessionId, timestamp: new Date().toISOString() };
    await appendFile(transcript, [
      { ...base, id: 'interrupted-user', kind: 'text', role: 'user', content: 'Check remaining work' },
      { ...base, id: 'interrupted-start', kind: 'status', status: 'acp_turn_started' },
      { ...base, id: 'retained-step', kind: 'tool_use', toolName: 'Bash', status: 'completed' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const interrupted = await sessionsService.fetchHistory(first.sessionId, { limit: 2 });
    assert.deepEqual(interrupted.messages.map(({ id, status }) => ({ id, status })), [
      { id: 'retained-step', status: 'completed' },
      { id: 'interrupted-start_interrupted', status: 'acp_turn_interrupted' },
    ]);

  } finally {
    closeConnection();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousDbPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previousDbPath;
    if (previousAgents === undefined) delete process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE; else process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = previousAgents;
    if (previousScope === undefined) delete process.env.CLOUDCLI_SESSION_PROVIDER; else process.env.CLOUDCLI_SESSION_PROVIDER = previousScope;
    await rm(directory, { recursive: true, force: true });
  }
});

test('ACP model discovery folds effort variants into base models and switches native variants on demand', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-acp-models-'));
  const previousHome = process.env.HOME;
  const previousDbPath = process.env.DATABASE_PATH;
  const previousAgents = process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE;
  closeConnection();
  resetAcpModelsCache();
  process.env.HOME = directory;
  process.env.DATABASE_PATH = path.join(directory, 'app.db');
  process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = path.join(directory, 'agents.json');
  const fixture = path.join(directory, 'agy-fixture.cjs');
  const trace = path.join(directory, 'trace.jsonl');
  try {
    await writeFile(process.env.DATABASE_PATH, '');
    await writeFile(process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE, JSON.stringify([
      { id: 'agy', label: 'Antigravity', protocol: 'acp', command: process.execPath, args: [fixture, trace] },
    ]));
    await writeFile(fixture, `
      const fs = require('node:fs');
      const [trace] = process.argv.slice(2);
      const out = (message) => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }));
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const req = JSON.parse(line);
        const params = req.params || {};
        fs.appendFileSync(trace, JSON.stringify({ method: req.method, params }) + '\\n');
        let result = {};
        if (req.method === 'initialize') {
          result = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } } };
        } else if (req.method === 'session/new' || req.method === 'session/resume') {
          result = {
            sessionId: 'agy-native-1',
            models: {
              currentModelId: 'gemini-4-neon-high',
              availableModels: [
                { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)', description: 'Default planner' },
                { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
                { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
                { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
                { modelId: 'orchestrator-neon', name: 'Orchestrator (Neon)' },
                { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
                { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
                { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
              ],
            },
          };
        } else if (req.method === 'session/prompt') {
          out({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } });
          result = { stopReason: 'end_turn' };
        }
        out({ id: req.id, result });
      });
    `);
    await initializeDatabase();

    const catalog = await getAcpSupportedModels();
    assert.equal(catalog.DEFAULT, 'gemini-4-neon');
    assert.deepEqual(catalog.OPTIONS, [
      {
        value: 'gemini-4-neon',
        label: 'Gemini 4 Neon',
        description: 'Default planner',
        effort: {
          default: 'high',
          values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
        },
      },
      { value: 'orchestrator-neon', label: 'Orchestrator (Neon)' },
      {
        value: 'claude-opus-5-5',
        label: 'Claude Opus 5.5',
        effort: {
          default: 'medium',
          values: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
        },
      },
    ]);
    assert.deepEqual(await getAcpCurrentActiveModel(), { model: 'gemini-4-neon' });

    const created = sessionsService.createAppSession('acp', directory, '', 'agy');
    await acpRuntime.run(
      'Switch model and effort',
      { sessionId: created.sessionId, model: 'claude-opus-5-5', effort: 'high' },
      { send() {} },
      {} as ProviderRuntimeContext,
    );
    await acpRuntime.run(
      'Switch effort on default model',
      { sessionId: created.sessionId, model: 'gemini-4-neon', effort: 'xhigh' },
      { send() {} },
      {} as ProviderRuntimeContext,
    );

    assert.deepEqual(await getAcpCurrentActiveModel(created.sessionId), { model: 'gemini-4-neon' });
    const traceEntries = (await readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(
      traceEntries.filter(({ method }) => method === 'session/set_model').map(({ params }) => params),
      [
        { sessionId: 'agy-native-1', modelId: 'claude-opus-5-5-high' },
        { sessionId: 'agy-native-1', modelId: 'gemini-4-neon-xhigh' },
      ],
    );
    assert.equal(traceEntries.filter(({ method }) => method === 'session/close').length, 3);

    // Report only the known startup failure, never arbitrary agent diagnostics.
    for (const rejected of [true, false]) {
      await writeFile(fixture, `
        process.stderr.write('private diagnostic');
        if (${rejected}) process.stderr.write('agy: 拒绝启动：专用代理出口未通过预期地区（US 或 SG）核验。');
        process.exitCode = 69;
      `);
      const fresh = sessionsService.createAppSession('acp', directory, '', 'agy');
      const errors: string[] = [];
      await acpRuntime.run('hello', { sessionId: fresh.sessionId }, {
        send(message) {
          const row = message as NormalizedMessage;
          if (row.kind === 'error') errors.push(String(row.content));
        },
      }, {} as ProviderRuntimeContext);
      assert.equal(errors.length, 1);
      assert.match(errors[0], rejected ? /美国.*新加坡/ : /exited before replying/);
      assert.doesNotMatch(errors[0], /private diagnostic/);
    }
  } finally {
    resetAcpModelsCache();
    closeConnection();
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    if (previousDbPath === undefined) delete process.env.DATABASE_PATH; else process.env.DATABASE_PATH = previousDbPath;
    if (previousAgents === undefined) delete process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE; else process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = previousAgents;
    await rm(directory, { recursive: true, force: true });
  }
});

test('parallel ACP catalogs stay scoped and a load-only agent resumes without duplicating its replay', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-acp-multi-'));
  const env = { HOME: directory, DATABASE_PATH: path.join(directory, 'app.db'),
    CLOUDCLI_WORKSPACE_AGENTS_FILE: path.join(directory, 'agents.json') };
  const previous = { ...process.env };
  closeConnection();
  resetAcpModelsCache();
  Object.assign(process.env, env);
  try {
    const fixture = path.join(directory, 'agent.cjs');
    await writeFile(env.DATABASE_PATH, '');
    await writeFile(env.CLOUDCLI_WORKSPACE_AGENTS_FILE, JSON.stringify(['kimi', 'qwen'].map((id) =>
      ({ id, label: id, protocol: 'acp', command: process.execPath, args: [fixture, id] }))));
    await writeFile(fixture, `
      const id = process.argv[2];
      const out = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
      const chunk = text => out({ method:'session/update', params:{ sessionId:id, update:{
        sessionUpdate:'agent_message_chunk', content:{type:'text', text} } } });
      let loaded = false;
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const req = JSON.parse(line);
        let result = {};
        if (req.method === 'initialize') result = {protocolVersion:1,agentCapabilities:{loadSession:true}};
        if (req.method === 'session/new') result = {sessionId:id, models:{
          currentModelId:id,availableModels:[{modelId:id,name:id}]}};
        if (req.method === 'session/load') {
          if (req.params.sessionId !== id) process.exit(2);
          loaded = true;
          chunk('old replay');
        }
        if (req.method === 'session/prompt') {
          chunk((loaded ? 'resumed ' : 'new ') + id);
          result = {stopReason:'end_turn'};
        }
        out({id:req.id,result});
      });
    `);
    await initializeDatabase();
    const first = sessionsService.createAppSession('acp', directory, '', 'kimi');
    const second = sessionsService.createAppSession('acp', directory, '', 'qwen');
    const catalogs = await Promise.all([first, second, first].map((session) => getAcpSupportedModels(session.sessionId)));
    assert.deepEqual(catalogs.map((catalog) => catalog.DEFAULT), ['kimi', 'qwen', 'kimi']);
    assert.deepEqual((await getAcpSupportedModels('unknown')).OPTIONS, []);
    for (const session of [first, second, first]) {
      await acpRuntime.run('hello', { sessionId: session.sessionId }, { send() {} }, {} as ProviderRuntimeContext);
    }
    const transcript = await sessionsService.fetchHistory(first.sessionId);
    assert.deepEqual(transcript.messages.filter((message) => message.role === 'assistant' && message.kind === 'text')
      .map((message) => message.content), ['new kimi', 'resumed kimi']);
    assert.equal((await getAcpSupportedModels(second.sessionId)).DEFAULT, 'qwen');
  } finally {
    closeConnection();
    resetAcpModelsCache();
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
    await rm(directory, { recursive: true, force: true });
  }
});
