import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { queueSessionRecentTopic } from '@/modules/providers/services/session-recent-topic.service.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { connectedClients } from '@/modules/websocket/index.js';
import type { NormalizedMessage } from '@/shared/types.js';

async function waitForTopic(id: string, expected: string): Promise<void> {
  const until = performance.now() + 2_000;
  while (sessionsDb.getSessionById(id)?.recent_topic !== expected && performance.now() < until) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(sessionsDb.getSessionById(id)?.recent_topic, expected);
}

test('local topics merge completed turns, respect the interval and backfill when opened', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'cloudcli-recent-topic-'));
  const worker = path.join(directory, 'fake-model');
  const calls = path.join(directory, 'worker-input.jsonl');
  const env = {
    DATABASE_PATH: path.join(directory, 'auth.db'),
    CLOUDCLI_RECENT_TOPIC_PYTHON: worker,
    CLOUDCLI_RECENT_TOPIC_MODEL_PATH: calls,
    CLOUDCLI_SESSION_ROOT: directory,
    CLOUDCLI_SESSION_PROVIDER: '',
  };
  const apiEnv = ['CLOUDCLI_RECENT_TOPIC_API_URL', 'CLOUDCLI_RECENT_TOPIC_API_MODEL'];
  const oldEnv = Object.fromEntries([...Object.keys(env), ...apiEnv].map((key) => [key, process.env[key]]));
  for (const key of apiEnv) delete process.env[key];
  Object.assign(process.env, env);
  const frames: Array<{ metadataOnly?: boolean; sessionId: string; session: { recentTopic?: string } }> = [];
  const connection = { readyState: 1, send: (data: string) => frames.push(JSON.parse(data)) };
  t.after(async () => {
    connectedClients.delete(connection as never);
    closeConnection();
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(env.DATABASE_PATH, '');
  await writeFile(worker, '#!/usr/bin/env python3\nimport json, sys\ntext = sys.stdin.read()\nwith open(sys.argv[2], "a") as f:\n    f.write(text + "\\n")\nprint(json.dumps(json.loads(text)[-1]["request"]))\n', { mode: 0o700 });
  closeConnection();
  await initializeDatabase();
  const sessionId = sessionsDb.createSession('native-topic-fixture', 'opencode', directory, 'Stable title');
  const oldId = sessionsDb.createSession('old-topic-fixture', 'opencode', directory, 'Old title');
  const originalActivity = sessionsDb.getSessionById(sessionId)?.updated_at;
  connectedClients.add(connection as never);

  let latestRequest = '核对原始会话标题';
  const readHistory = t.mock.method(sessionsService, 'fetchHistory', async (id: string) => {
    const base = { sessionId: id, provider: 'opencode', timestamp: '', kind: 'text' } as const;
    const messages: NormalizedMessage[] = [
      { ...base, id: 'prompt', role: 'user', content: `<cloudcli-dsh-go-automatic-v1>自动说明</cloudcli-dsh-go-automatic-v1>\n${latestRequest}` },
      { ...base, id: 'tool', kind: 'tool_result', content: '不应进入摘要的工具日志' },
      { ...base, id: 'answer', role: 'assistant', content: '已经核对' },
    ];
    return { messages, total: messages.length, hasMore: false, offset: 0, limit: 200 };
  });

  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  queueSessionRecentTopic(sessionId, 'turn');
  t.mock.timers.tick(5_000);
  latestRequest = '排查安卓切换窗口白屏';
  queueSessionRecentTopic(sessionId, 'turn');
  t.mock.timers.tick(9_999);
  assert.equal(readHistory.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await waitForTopic(sessionId, latestRequest);
  assert.equal(sessionsDb.getSessionById(sessionId)?.custom_name, 'Stable title');
  assert.equal(sessionsDb.getSessionById(sessionId)?.updated_at, originalActivity);
  assert.deepEqual(frames.map((frame) => [frame.metadataOnly, frame.sessionId, frame.session.recentTopic]), [[true, sessionId, latestRequest]]);

  latestRequest = '总结最近话题：检查应用日志保存位置';
  queueSessionRecentTopic(sessionId, 'turn');
  t.mock.timers.tick(29_999);
  assert.equal(readHistory.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await waitForTopic(sessionId, '检查应用日志保存位置');
  latestRequest = '补齐旧会话的简短近况';
  queueSessionRecentTopic(oldId, 'open');
  t.mock.timers.tick(1);
  await waitForTopic(oldId, latestRequest);
  queueSessionRecentTopic(oldId, 'open');
  t.mock.timers.tick(30_000);
  assert.equal(readHistory.mock.callCount(), 3);
  assert.doesNotMatch(await readFile(calls, 'utf8'), /工具日志|自动说明/);

  process.env.CLOUDCLI_RECENT_TOPIC_API_URL = 'https://example.invalid/v1/chat/completions';
  process.env.CLOUDCLI_RECENT_TOPIC_API_MODEL = 'served-local-model';
  const newId = sessionsDb.createSession('loopback-topic-fixture', 'opencode', directory, 'Loopback title');
  queueSessionRecentTopic(newId, 'open');
  t.mock.timers.tick(1);
  assert.equal(readHistory.mock.callCount(), 3);

  process.env.CLOUDCLI_RECENT_TOPIC_API_URL = 'http://127.0.0.1:18078/v1/chat/completions';
  const fetchTopic = t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: '最近在聊：直接调用本地推理服务' } }],
  }));
  latestRequest = '将摘要接入当前的本地模型';
  queueSessionRecentTopic(newId, 'open');
  t.mock.timers.tick(1);
  await waitForTopic(newId, '直接调用本地推理服务');
  assert.equal(fetchTopic.mock.callCount(), 1);
  const [url, options] = fetchTopic.mock.calls[0].arguments as [URL, RequestInit];
  assert.equal(url.href, process.env.CLOUDCLI_RECENT_TOPIC_API_URL);
  assert.equal(options.redirect, 'error');
  const body = JSON.parse(String(options.body));
  assert.equal(body.model, 'served-local-model');
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
  assert.match(body.messages[1].content, /将摘要接入当前的本地模型/);
  assert.doesNotMatch(body.messages[1].content, /工具日志|自动说明/);
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 3);
});

test('Codex titles settle after two turns, survive sync and stay fixed when the subject changes', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'cloudcli-codex-progress-'));
  const env = {
    DATABASE_PATH: path.join(root, 'auth.db'),
    CLOUDCLI_SESSION_ROOT: root,
    CLOUDCLI_SESSION_PROVIDER: 'codex',
    CLOUDCLI_RECENT_TOPIC_API_URL: 'http://127.0.0.1:18078/v1/chat/completions',
    CLOUDCLI_RECENT_TOPIC_API_MODEL: 'local-test',
  };
  const saved = { ...process.env };
  t.after(async () => {
    closeConnection();
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  closeConnection();
  await initializeDatabase();
  const sessionId = 'codex-title-app';
  sessionsDb.createAppSession(sessionId, 'codex', root, '最初的临时标题');
  sessionsDb.assignProviderSessionId(sessionId, 'codex-title-thread');
  const row = () => sessionsDb.getSessionById(sessionId);
  const messages: NormalizedMessage[] = [];
  const turn = (request: string, reply: string) => {
    const base = { sessionId, provider: 'codex', timestamp: '', kind: 'text' } as const;
    messages.push({ ...base, id: String(messages.length), role: 'user', content: request });
    messages.push({ ...base, id: String(messages.length), role: 'assistant', content: reply });
  };
  t.mock.method(sessionsService, 'fetchHistory', async () => ({
    messages, total: messages.length, hasMore: false, offset: 0, limit: null,
  }));
  let nativeName: string | null = '切换服务器浏览器并请用户操作';
  t.mock.method(codexAppServer, 'setGeneratedThreadName', async (_id: string, name: string, guard: (value: string | null) => boolean) => {
    if (!guard(nativeName)) return false;
    nativeName = name;
    return true;
  });
  const outputs = [
    '已完成工作区检查',
    '{"title":"实验流程设计","progress":"已确定实验方案，待运行"}',
    '对照实验已运行，等待结果',
    '已核对列表的两种布局',
    '继续核对两种布局的显示效果',
    '<tool_call>',
  ];
  const prompts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    prompts.push(String(options.body));
    return Response.json({ choices: [{ message: { content: outputs.shift() } }] });
  });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const run = async (request: string, progress: string) => {
    turn(request, progress);
    queueSessionRecentTopic(sessionId, 'turn');
    t.mock.timers.tick(2_001);
    await waitForTopic(sessionId, progress);
  };
  await run('核对最初的工作区', '已完成工作区检查');
  assert.equal(row()?.custom_name, '最初的临时标题');
  await run('设计对照实验', '已确定实验方案，待运行');
  assert.equal(row()?.custom_name, '实验流程设计');
  assert.equal(row()?.title_origin, 'generated');
  assert.equal(nativeName, '实验流程设计');
  assert.equal(sessionsDb.updateSessionCustomName(sessionId, '切换服务器浏览器并请用户操作'), false);
  await run('继续运行', '对照实验已运行，等待结果');
  assert.equal(row()?.custom_name, '实验流程设计');
  assert.doesNotMatch(prompts[2], /最初的工作区|另拟一个稳定主标题/);
  assert.match(prompts[2], /previousProgress/);
  await run('换个话题，检查列表布局', '已核对列表的两种布局');
  assert.equal(row()?.custom_name, '实验流程设计');
  assert.equal(nativeName, '实验流程设计');
  assert.doesNotMatch(prompts[3], /另拟一个稳定主标题/);
  assert.doesNotMatch(prompts[3], /对照实验/);
  sessionsDb.updateSessionCustomName(sessionId, '我命名的会话', true);
  await run('切换到另一种布局', '继续核对两种布局的显示效果');
  assert.equal(row()?.custom_name, '我命名的会话');
  assert.doesNotMatch(prompts[4], /另拟一个稳定主标题/);
  turn('继续检查', '已经查完');
  queueSessionRecentTopic(sessionId, 'turn');
  t.mock.timers.tick(2_001);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(outputs.length, 0);
  assert.equal(row()?.recent_topic, '继续核对两种布局的显示效果');
});
