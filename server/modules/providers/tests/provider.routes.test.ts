import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { closeConnection, initializeDatabase, sessionsDb } from '@/modules/database/index.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { agyQuotaService } from '@/modules/providers/services/agy-quota.service.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import type { IProvider } from '@/shared/interfaces.js';
import type { BackgroundTaskSummary, WorkflowAgentActivity } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

async function withProviderServer(
  run: (baseUrl: string, workspacePath: string) => Promise<void>,
): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'provider-routes-'));

  closeConnection();
  process.env.DATABASE_PATH = path.join(tempDirectory, 'auth.db');
  await writeFile(process.env.DATABASE_PATH, '');
  await initializeDatabase();

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`, path.join(tempDirectory, 'workspace'));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('viewer history reads new rows from the original native transcript', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    const transcript = path.join(path.dirname(workspacePath), 'viewer-rollout.jsonl');
    const id = '01a2a701-7360-7000-8000-000000000001';
    const stamp = '2026-12-24T00:00:00.000Z';
    const meta = { type: 'session_meta', timestamp: stamp, payload: { id, cwd: workspacePath, source: 'cli' } };
    const user = { type: 'event_msg', timestamp: stamp, payload: { type: 'user_message', message: 'Read from native Codex' } };
    const original = [meta, user].map(row => JSON.stringify(row)).join('\n') + '\n';
    await writeFile(transcript, original);
    sessionsDb.createSession(id, 'codex', workspacePath, 'Viewer test', stamp, stamp, transcript);

    const getHistory = async () => {
      const response = await fetch(`${baseUrl}/api/providers/sessions/${id}/messages?limit=48&offset=0&viewOnly=1`);
      assert.equal(response.status, 200);
      const payload = await response.json() as { data: { messages: { content: string }[] } };
      return payload.data.messages.map(message => message.content);
    };

    assert.deepEqual(await getHistory(), ['Read from native Codex']);
    assert.equal(await readFile(transcript, 'utf8'), original);
    const reply = { type: 'response_item', timestamp: '2026-12-24T00:00:01.000Z', payload: {
      type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Native Codex output' }],
    } };
    await appendFile(transcript, JSON.stringify(reply) + '\n');
    assert.deepEqual(await getHistory(), ['Read from native Codex', 'Native Codex output']);
  });
});

test('Codex quota route retries after an upstream failure and shares a fresh read between callers', async (t) => {
  await withProviderServer(async (baseUrl) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const weekly = { usedPercent: 25, windowDurationMins: 10_080, resetsAt: 1_800_000_000 };
    const hourly = { usedPercent: 100, windowDurationMins: 300, resetsAt: null };
    const upstream = t.mock.method(codexAppServer, 'readAccountRateLimits');
    upstream.mock.mockImplementation(async () => ({ rateLimits: { secondary: weekly } }));
    upstream.mock.mockImplementationOnce(async () => { throw new Error('upstream details'); });

    const getQuota = () => fetch(baseUrl + '/api/providers/codex/quota');
    const failed = await getQuota();
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), {
      success: false,
      error: { code: 'CODEX_QUOTA_UNAVAILABLE', message: 'Codex quota is currently unavailable.' },
    });

    upstream.mock.mockImplementationOnce(async () => ({
      rateLimitResetCredits: {
        availableCount: 2,
        credits: [
          { status: 'available', expiresAt: null },
          { status: 'redeemed', expiresAt: 1_900_000_000 },
          { status: 'available', expiresAt: 1_900_000_000 },
          { status: 'available', expiresAt: 1 },
        ],
      },
      rateLimitsByLimitId: {
        codex: { primary: hourly, secondary: weekly },
        model_specific: { primary: { ...hourly, usedPercent: 0 } },
      },
    }));
    const results = await Promise.all([getQuota(), getQuota()]);
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await result.json(), {
        success: true,
        data: { windows: [
          { durationMinutes: 300, remainingPercent: 0, resetsAt: null },
          { durationMinutes: 10_080, remainingPercent: 75, resetsAt: weekly.resetsAt },
        ], resetCards: { availableCount: 2, expirations: [1_900_000_000, null] } },
      });
    }
    assert.equal(upstream.mock.callCount(), 2);

    now += 15_001;
    assert.deepEqual(await (await getQuota()).json(), {
      success: true,
      data: { windows: [{ durationMinutes: 10_080, remainingPercent: 75, resetsAt: weekly.resetsAt }] },
    });
    assert.equal(upstream.mock.callCount(), 3);
  });
});

test('AGY quota route parses groups, ignores epoch resets, and shares a cached read', async (t) => {
  await withProviderServer(async (baseUrl) => {
    let now = Date.now() + 30_000;
    t.mock.method(Date, 'now', () => now);
    const upstream = t.mock.method(agyQuotaService, 'readRawUsage');
    upstream.mock.mockImplementationOnce(async () => { throw new Error('cli failed'); });

    const getQuota = () => fetch(baseUrl + '/api/providers/agy/quota');
    const failed = await getQuota();
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), {
      success: false,
      error: { code: 'AGY_QUOTA_UNAVAILABLE', message: 'AGY quota is currently unavailable.' },
    });

    upstream.mock.mockImplementation(async () => ({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.076, reset_time: '2026-12-15T16:14:21Z' },
                { id: 'gemini-5h', window: '5h', remaining_fraction: 0.878, reset_time: '2026-12-13T19:59:40Z' },
              ],
            },
            {
              name: 'Claude and GPT models',
              buckets: [
                { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
              ],
            },
          ],
        },
      },
    }));

    const results = await Promise.all([getQuota(), getQuota()]);
    const expected = {
      success: true,
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-5h', window: '5h', durationMinutes: 300, remainingPercent: 88, resetsAt: 1_797_191_980 },
              { id: 'gemini-weekly', window: 'weekly', durationMinutes: 10_080, remainingPercent: 8, resetsAt: 1_797_351_261 },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-5h', window: '5h', durationMinutes: 300, remainingPercent: 100, resetsAt: null },
            ],
          },
        ],
      },
    };
    for (const result of results) {
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await result.json(), expected);
    }
    assert.equal(upstream.mock.callCount(), 2);

    now += 15_001;
    assert.equal((await getQuota()).status, 200);
    assert.equal(upstream.mock.callCount(), 3);
  });
});

test('session creation route names a CloudCLI session from the initial message', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    const response = await fetch(`${baseUrl}/api/providers/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        provider: 'codex',
        projectPath: workspacePath,
        initialMessage: 'abcd  efg\nhij klm nop',
      }),
    });
    const payload = await response.json() as {
      data: { sessionId: string; sessionName: string };
    };

    assert.equal(response.status, 201);
    assert.equal(payload.data.sessionName, 'abcd efg hij klm');
    assert.equal(
      sessionsDb.getSessionById(payload.data.sessionId)?.custom_name,
      'abcd efg hij klm',
    );
  });
});

test('terminal chat route validates text and confirms delivery only after the existing session accepts it', async () => {
  const original = sessionsService.sendTerminalMessage;
  const calls: unknown[][] = [];
  sessionsService.sendTerminalMessage = async (...args) => { calls.push(args); return { submittedAt: 123 }; };
  try {
    await withProviderServer(async (baseUrl) => {
      const send = (body: unknown) => fetch(`${baseUrl}/api/providers/sessions/original/terminal-messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const invalid = await send({ message: 123, requestId: 'r1' });
      assert.equal(invalid.status, 400);
      assert.equal(calls.length, 0);
      const response = await send({ message: '继续研究\n先核对机制', requestId: 'r1' });
      assert.equal(response.status, 200);
      assert.deepEqual(calls, [['original', '继续研究\n先核对机制', 'r1']]);
      assert.deepEqual((await response.json() as { data: unknown }).data, { delivered: true, requestId: 'r1', submittedAt: 123 });
      const attachments = [{ path: '/home/test/.cloudcli/assets/paper.pdf', name: 'paper.pdf' }];
      assert.equal((await send({ message: '', requestId: 'attachment-1', attachments })).status, 200);
      assert.deepEqual(calls[1], ['original', '', 'attachment-1', attachments]);
      assert.equal((await send({ message: 'hello', requestId: 'invalid-files', attachments: 'bad' })).status, 400);
      assert.equal((await send({ message: 'hello', requestId: 'too-many', attachments: Array(11).fill(attachments[0]) })).status, 400);
      assert.equal(calls.length, 2);
      sessionsService.sendTerminalMessage = async () => {
        throw new AppError('Terminal unavailable', { code: 'TERMINAL_INPUT_FAILED', statusCode: 409 });
      };
      const refused = await send({ message: '继续', requestId: 'r2' });
      assert.equal(refused.status, 409);
      assert.equal((await refused.json() as { success: boolean }).success, false);
    });
  } finally {
    sessionsService.sendTerminalMessage = original;
  }
});

test('follow-ups distinguish queued receipts from steering and reject unsupported queue actions', async t => {
  const send = t.mock.method(sessionsService, 'sendTerminalMessage', async () => ({ submittedAt: 123, queued: true }));
  const change = t.mock.method(sessionsService, 'changeTerminalQueue', async () => {});
  const steer = t.mock.method(sessionsService, 'steerTerminalQueue', async () => {});
  await withProviderServer(async baseUrl => {
    const post = (path: string, body: unknown) => fetch(`${baseUrl}/api/providers/sessions/original/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const message = { message: '下一条', requestId: 'r1' };
    assert.equal((await post('terminal-messages', { ...message, followUp: 'invalid' })).status, 400);
    assert.equal(send.mock.calls.length, 0);
    const queued = await post('terminal-messages', { ...message, followUp: 'queue' });
    assert.deepEqual((await queued.json() as { data: unknown }).data, { delivered: false, queued: true, submittedAt: 123, requestId: 'r1' });
    assert.equal(send.mock.calls[0].arguments.at(-1), 'queue');
    await post('terminal-messages', { ...message, followUp: 'steer' });
    assert.equal(send.mock.calls[1].arguments.at(-1), 'steer');
    assert.equal((await post('terminal-queue/pending', { action: 'start' })).status, 400);
    assert.equal((await post('terminal-queue/pending', { action: 'steer' })).status, 400);
    assert.equal((await post('terminal-queue/pending', { action: 'steer', startedAt: '100' })).status, 400);
    assert.equal((await post('terminal-queue/pending', { action: 'steer', startedAt: 100, message: 'forged' })).status, 200);
    assert.deepEqual(steer.mock.calls.map(call => call.arguments), [['original', 'pending', 100]]);
    assert.equal((await post('terminal-queue/pending', { action: 'first' })).status, 200);
    assert.equal((await post('terminal-queue/pending', { action: 'cancel' })).status, 200);
    assert.deepEqual(change.mock.calls.map(call => call.arguments), [['original', 'pending', 'first'], ['original', 'pending', 'cancel']]);
  });
});

test('terminal activity route reports lifecycle separately from the delivery endpoint', async () => {
  const original = sessionsService.getTerminalActivity;
  const calls: string[] = [];
  sessionsService.getTerminalActivity = async (sessionId) => {
    calls.push(sessionId);
    return { state: 'running', startedAt: 100, updatedAt: 200, submittedAt: null, serverTime: 300 };
  };
  try {
    await withProviderServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/providers/sessions/original/terminal-activity`);
      assert.equal(response.status, 200);
      assert.deepEqual(calls, ['original']);
      assert.equal((await response.json() as { data: { state: string } }).data.state, 'running');
    });
  } finally { sessionsService.getTerminalActivity = original; }
});

test('the terminal model route forwards the model and reports a runtime refusal', async (t) => {
  const switchModel = t.mock.method(sessionsService, 'setTerminalModel', async (_id: string, model: string, effort?: string) => ({ model, effort }));
  await withProviderServer(async (baseUrl) => {
    const pick = (body: unknown) => fetch(`${baseUrl}/api/providers/sessions/original/terminal-model`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await pick({ model: '' })).status, 400);
    assert.equal((await pick({ model: 'gpt-6.2-sol', effort: '' })).status, 400);
    assert.equal(switchModel.mock.callCount(), 0);
    const confirmed = await pick({ model: 'gpt-6.2-sol', effort: 'high' });
    assert.equal(confirmed.status, 200);
    assert.deepEqual(switchModel.mock.calls[0].arguments, ['original', 'gpt-6.2-sol', 'high']);
    assert.deepEqual(await confirmed.json(), { success: true, data: { model: 'gpt-6.2-sol', effort: 'high' } });
    switchModel.mock.mockImplementationOnce(async () => {
      throw new AppError('No confirmation', { code: 'TERMINAL_MODEL_NOT_CONFIRMED', statusCode: 409 });
    });
    assert.equal((await pick({ model: 'gpt-6-astra' })).status, 409);
  });
});

test('the terminal model catalog uses Codex options for the session workspace', async (t) => {
  const models = [{ value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', effort: { default: 'low', values: [{ value: 'low' }, { value: 'high' }] } }];
  const listModels = t.mock.method(codexAppServer, 'listTerminalModels', async () => models);
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession('catalog-session', 'codex', workspacePath);
    const response = await fetch(`${baseUrl}/api/providers/sessions/catalog-session/terminal-model`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true, data: { models } });
    assert.deepEqual(listModels.mock.calls[0].arguments, [workspacePath]);
    const rejected = await fetch(`${baseUrl}/api/providers/sessions/catalog-session/terminal-model`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'gpt-6.2-sol', effort: 'ultra' }),
    });
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json() as { error: { code: string } }).error.code, 'TERMINAL_EFFORT_UNAVAILABLE');
  });
});

test('conversation search streams title matches before transcript results', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession(
      'title-only-session',
      'codex',
      workspacePath,
      'Release planning notes',
    );
    const transcriptPath = path.join(path.dirname(workspacePath), 'codex-search.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({
      type: 'event_msg',
      timestamp: '2026-08-12T09:00:00.000Z',
      payload: {
        type: 'user_message',
        kind: 'plain',
        message: 'Release planning also appears in this conversation.',
      },
    })}\n`);
    sessionsDb.createSession(
      'transcript-session',
      'codex',
      workspacePath,
      'Unrelated session',
      undefined,
      undefined,
      transcriptPath,
    );

    const response = await fetch(
      `${baseUrl}/api/providers/search/sessions?q=release%20planning&limit=50`,
    );
    const eventStream = await response.text();
    const titleEventIndex = eventStream.indexOf('event: title-results');
    const conversationEventIndex = eventStream.indexOf('event: result');
    const doneEventIndex = eventStream.indexOf('event: done');

    assert.equal(response.status, 200);
    assert.ok(titleEventIndex >= 0);
    assert.ok(conversationEventIndex > titleEventIndex);
    assert.ok(doneEventIndex > titleEventIndex);

    const titleDataLine = eventStream
      .slice(titleEventIndex, conversationEventIndex)
      .split('\n')
      .find((line) => line.startsWith('data: '));
    assert.ok(titleDataLine);

    const titlePayload = JSON.parse(titleDataLine.slice('data: '.length)) as {
      titleResults: Array<{
        sessionId: string;
        sessionTitle: string;
        provider: string;
      }>;
    };
    assert.equal(titlePayload.titleResults.length, 1);
    assert.equal(titlePayload.titleResults[0]?.sessionId, 'title-only-session');
    assert.equal(titlePayload.titleResults[0]?.sessionTitle, 'Release planning notes');
    assert.equal(titlePayload.titleResults[0]?.provider, 'codex');
  });
});

test('reasoning effort is persisted and returned with the active session model', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    sessionsDb.createAppSession('effort-session', 'codex', workspacePath);

    const updateResponse = await fetch(
      `${baseUrl}/api/providers/codex/sessions/effort-session/active-effort`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ effort: 'ultra' }),
      },
    );
    const updatePayload = await updateResponse.json() as {
      data: { effort: string; sessionId: string };
    };

    assert.equal(updateResponse.status, 200);
    assert.equal(updatePayload.data.effort, 'ultra');
    assert.equal(sessionsDb.getSessionById('effort-session')?.effort, 'ultra');

    const readResponse = await fetch(
      `${baseUrl}/api/providers/codex/sessions/effort-session/active-model`,
    );
    const readPayload = await readResponse.json() as {
      data: { effort: string | null; sessionId: string };
    };

    assert.equal(readResponse.status, 200);
    assert.equal(readPayload.data.sessionId, 'effort-session');
    assert.equal(readPayload.data.effort, 'ultra');
  });
});

test('model routes expose immutable defaults and full custom model CRUD', async () => {
  await withProviderServer(async (baseUrl) => {
    const initialResponse = await fetch(`${baseUrl}/api/providers/codex/models`);
    const initialPayload = await initialResponse.json() as {
      data: {
        cache?: unknown;
        models: {
          OPTIONS: Array<{ recordId?: number; value: string; isCustom: boolean }>;
        };
      };
    };
    assert.equal(initialResponse.status, 200);
    assert.equal('cache' in initialPayload.data, false);
    const predefined = initialPayload.data.models.OPTIONS[0];
    assert.equal(predefined.isCustom, false);
    assert.equal(predefined.recordId, undefined);

    const createResponse = await fetch(`${baseUrl}/api/providers/codex/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'Gateway GPT', id: 'gateway/gpt' }),
    });
    const createPayload = await createResponse.json() as {
      data: { model: { recordId: number; value: string; label: string; isCustom: boolean } };
    };
    assert.equal(createResponse.status, 201);
    assert.equal(createPayload.data.model.isCustom, true);
    const customRecordId = createPayload.data.model.recordId;

    const updateResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/${customRecordId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Gateway GPT Updated', id: 'gateway/gpt-v2' }),
      },
    );
    const updatePayload = await updateResponse.json() as {
      data: { model: { value: string; label: string } };
    };
    assert.equal(updateResponse.status, 200);
    assert.equal(updatePayload.data.model.value, 'gateway/gpt-v2');
    assert.equal(updatePayload.data.model.label, 'Gateway GPT Updated');

    const immutableResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/999999`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Changed', id: 'changed' }),
      },
    );
    const immutablePayload = await immutableResponse.json() as { error: { code: string } };
    assert.equal(immutableResponse.status, 404);
    assert.equal(immutablePayload.error.code, 'MODEL_NOT_FOUND');

    const deleteResponse = await fetch(
      `${baseUrl}/api/providers/codex/models/${customRecordId}`,
      { method: 'DELETE' },
    );
    const deletePayload = await deleteResponse.json() as {
      data: { models: { OPTIONS: Array<{ recordId: number }> } };
    };
    assert.equal(deleteResponse.status, 200);
    assert.equal(
      deletePayload.data.models.OPTIONS.some((option) => option.recordId === customRecordId),
      false,
    );
  });
});

test('the custom-only route restricts a provider catalog to its custom models', async () => {
  await withProviderServer(async (baseUrl) => {
    type Catalog = {
      OPTIONS: Array<{ value: string; isCustom: boolean }>;
      DEFAULT: string;
      CUSTOM_MODELS_ONLY?: boolean;
    };
    const readCatalog = async (provider: string): Promise<Catalog> => {
      const response = await fetch(`${baseUrl}/api/providers/${provider}/models`);
      return (await response.json() as { data: { models: Catalog } }).data.models;
    };
    const putCustomOnly = async (provider: string, body: unknown) => {
      const response = await fetch(`${baseUrl}/api/providers/${provider}/models/custom-only`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        payload: await response.json() as {
          data?: { provider: string; models: Catalog };
          error?: { code: string };
        },
      };
    };

    const builtIn = await readCatalog('codex');
    assert.equal(builtIn.CUSTOM_MODELS_ONLY, false);
    assert.ok(builtIn.OPTIONS.length > 0);

    for (const [model, id] of [['Gateway One', 'gateway/one'], ['Gateway Two', 'gateway/two']]) {
      const created = await fetch(`${baseUrl}/api/providers/codex/models`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, id }),
      });
      assert.equal(created.status, 201);
    }

    const enabled = await putCustomOnly('codex', { enabled: true });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.payload.data?.provider, 'codex');
    assert.deepEqual(
      enabled.payload.data?.models.OPTIONS.map((option) => option.value),
      ['gateway/one', 'gateway/two'],
    );
    assert.equal(enabled.payload.data?.models.DEFAULT, 'gateway/one');
    assert.equal(enabled.payload.data?.models.CUSTOM_MODELS_ONLY, true);
    // Persisted, and scoped to the one provider.
    assert.deepEqual(await readCatalog('codex'), enabled.payload.data?.models);
    assert.equal((await readCatalog('cursor')).CUSTOM_MODELS_ONLY, false);

    for (const invalid of [{}, { enabled: 'true' }, { enabled: 1 }, []]) {
      const rejected = await putCustomOnly('codex', invalid);
      assert.equal(rejected.status, 400, JSON.stringify(invalid));
      assert.equal(rejected.payload.error?.code, 'INVALID_CUSTOM_MODELS_ONLY');
    }
    assert.equal((await readCatalog('codex')).CUSTOM_MODELS_ONLY, true);

    const disabled = await putCustomOnly('codex', { enabled: false });
    assert.equal(disabled.status, 200);
    assert.equal(disabled.payload.data?.models.DEFAULT, builtIn.DEFAULT);
    assert.equal(
      disabled.payload.data?.models.OPTIONS.length,
      builtIn.OPTIONS.length + 2,
    );
  });
});

test('custom model routes accept, validate, and return reasoning-effort levels', async () => {
  await withProviderServer(async (baseUrl) => {
    const postModel = async (provider: string, body: unknown) => {
      const response = await fetch(`${baseUrl}/api/providers/${provider}/models`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return {
        status: response.status,
        payload: await response.json() as {
          data?: {
            model: { recordId: number; effort?: unknown };
            models: { OPTIONS: Array<{ value: string; effort?: unknown }> };
          };
          error?: { code: string; message?: string };
        },
      };
    };

    const created = await postModel('claude', {
      model: 'My Custom Model',
      id: 'my-custom-model',
      effort: { values: [' low ', 'high'], default: 'high' },
    });
    const expectedEffort = { default: 'high', values: [{ value: 'low' }, { value: 'high' }] };
    assert.equal(created.status, 201);
    assert.deepEqual(created.payload.data?.model.effort, expectedEffort);

    const catalogResponse = await fetch(`${baseUrl}/api/providers/claude/models`);
    const catalogPayload = await catalogResponse.json() as {
      data: { models: { OPTIONS: Array<{ value: string; effort?: unknown }>; EFFORT_LEVELS?: string[] } };
    };
    assert.deepEqual(
      catalogPayload.data.models.OPTIONS.find((option) => option.value === 'my-custom-model')?.effort,
      expectedEffort,
    );
    // The model library's toggles come from here, not from the built-in models.
    assert.deepEqual(
      catalogPayload.data.models.EFFORT_LEVELS,
      ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    );

    // OpenCode's allowed levels do not depend on which upstream providers the
    // machine running the tests has connected.
    const openCodeModel = await postModel('opencode', {
      model: 'Router model',
      id: 'openrouter/router-model',
      effort: { values: ['none', 'high'] },
    });
    assert.equal(openCodeModel.status, 201, JSON.stringify(openCodeModel.payload));
    assert.deepEqual(openCodeModel.payload.data?.model.effort, { values: [{ value: 'none' }, { value: 'high' }] });

    // A PATCH from a client that predates effort metadata keeps the levels.
    const renameResponse = await fetch(
      `${baseUrl}/api/providers/claude/models/${created.payload.data?.model.recordId}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'Renamed', id: 'my-custom-model' }),
      },
    );
    const renamePayload = await renameResponse.json() as { data: { model: { effort?: unknown } } };
    assert.equal(renameResponse.status, 200);
    assert.deepEqual(renamePayload.data.model.effort, expectedEffort);

    const invalidPayloads: Array<{ provider: string; effort: unknown; code: string }> = [
      { provider: 'claude', effort: { values: ['low', 'low'] }, code: 'INVALID_MODEL_EFFORT' },
      { provider: 'claude', effort: { values: ['low', ''] }, code: 'INVALID_MODEL_EFFORT' },
      { provider: 'claude', effort: { values: ['low'], default: 'high' }, code: 'INVALID_MODEL_EFFORT' },
      { provider: 'claude', effort: { values: ['turbo'] }, code: 'INVALID_MODEL_EFFORT' },
      { provider: 'claude', effort: 'high', code: 'INVALID_MODEL_EFFORT' },
      { provider: 'cursor', effort: { values: ['low'] }, code: 'MODEL_EFFORT_NOT_SUPPORTED' },
    ];
    for (const [index, invalid] of invalidPayloads.entries()) {
      const rejected = await postModel(invalid.provider, {
        model: `Invalid ${index}`,
        id: `invalid-${index}`,
        effort: invalid.effort,
      });
      assert.equal(rejected.status, 400, JSON.stringify(invalid));
      assert.equal(rejected.payload.error?.code, invalid.code, JSON.stringify(invalid));
    }

    // An oversized list is refused by its length, before any entry is walked:
    // the JSON parser accepts bodies of up to 50 MB.
    const oversized = await postModel('claude', {
      model: 'Oversized',
      id: 'oversized',
      effort: { values: Array.from({ length: 33 }, (_, index) => `level-${index}`) },
    });
    assert.equal(oversized.status, 400);
    assert.equal(oversized.payload.error?.code, 'INVALID_MODEL_EFFORT');
    assert.match(oversized.payload.error?.message ?? '', /at most 32 effort levels/);
  });
});

test('the running-sessions route reports a session held open for background work', async () => {
  // The client polls this route to keep every tab's activity map in step, so
  // a session whose turn ended but whose agent is still running has to be in
  // the payload — flagged as background work, with the tasks to show and stop.
  const tasks: BackgroundTaskSummary[] = [{
    taskId: 'a73dc7a6442f7c415',
    toolUseId: 'toolu_013sUz4iWcNjN6BskVkHUCAr',
    taskType: 'local_agent',
    description: 'Investigate the flaky test',
    startedAt: 1_700_000_000_000,
  }];
  const realListProviders = providerRegistry.listProviders;
  providerRegistry.listProviders = () => [{
    id: 'claude',
    runtime: { listBackgroundWork: () => [{ sessionId: 'held-session', tasks }] },
  } as unknown as IProvider];

  try {
    await withProviderServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/providers/sessions/running`);
      const payload = await response.json() as { data: { sessions: unknown[]; terminalSessionIds: unknown[] } };

      assert.equal(response.status, 200);
      assert.ok(Array.isArray(payload.data.terminalSessionIds));
      assert.deepEqual(payload.data.sessions, [{
        sessionId: 'held-session',
        provider: 'claude',
        startedAt: 1_700_000_000_000,
        lastSeq: 0,
        background: true,
        canInterrupt: false,
        tasks,
      }]);
    });
  } finally {
    providerRegistry.listProviders = realListProviders;
  }
});

const WORKFLOW_SESSION_ID = 'claude-workflow-routes-session';
const WORKFLOW_RUN_ID = 'wf_16fbf852-274';
const FINISHED_AGENT_ID = 'aa1e064cf8bd159d6';
const UNREPORTED_AGENT_ID = 'ab89f2cde612a51b1';

/**
 * Writes a workflow run's directory the way a real run leaves it under the
 * session's transcript directory: one `agent-<id>.jsonl` per agent, in the
 * row shape an Agent subagent's transcript has, and the journal beside them.
 */
async function writeWorkflowRun(projectDirectory: string): Promise<string> {
  const sessionPath = path.join(projectDirectory, `${WORKFLOW_SESSION_ID}.jsonl`);
  await mkdir(projectDirectory, { recursive: true });
  await writeFile(sessionPath, `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: WORKFLOW_SESSION_ID, timestamp: '2026-08-21T10:32:10.000Z', message: { role: 'user', content: 'audit the frontend' } })}\n`, 'utf8');

  const runDir = path.join(projectDirectory, WORKFLOW_SESSION_ID, 'subagents', 'workflows', WORKFLOW_RUN_ID);
  await mkdir(runDir, { recursive: true });

  const agentRows = (agentId: string) => [
    { parentUuid: null, isSidechain: true, agentId, type: 'user', uuid: `${agentId}-u1`, timestamp: '2026-08-21T10:32:20.000Z', message: { role: 'user', content: 'You are the analysis step of a code-quality audit.' } },
    { parentUuid: `${agentId}-u1`, isSidechain: true, agentId, type: 'assistant', uuid: `${agentId}-a1`, timestamp: '2026-08-21T10:32:25.000Z', message: { role: 'assistant', model: 'claude-opus-4-1', content: [{ type: 'tool_use', id: `toolu_${agentId}_1`, name: 'Grep', input: { pattern: 'useSidebar' } }] } },
    { parentUuid: `${agentId}-a1`, isSidechain: true, agentId, type: 'user', uuid: `${agentId}-u2`, timestamp: '2026-08-21T10:32:26.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${agentId}_1`, content: 'src/modules/sidebar/useSidebar.ts' }] } },
    { parentUuid: `${agentId}-u2`, isSidechain: true, agentId, type: 'assistant', uuid: `${agentId}-a2`, timestamp: '2026-08-21T10:32:40.000Z', message: { role: 'assistant', model: 'claude-opus-4-1', content: [{ type: 'text', text: 'One hook owns the sidebar.' }] } },
  ];
  for (const agentId of [FINISHED_AGENT_ID, UNREPORTED_AGENT_ID]) {
    await writeFile(path.join(runDir, `agent-${agentId}.jsonl`), `${agentRows(agentId).map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
    await writeFile(path.join(runDir, `agent-${agentId}.meta.json`), JSON.stringify({ agentType: 'workflow-subagent', spawnDepth: 1 }), 'utf8');
  }
  const journal = [
    { type: 'started', key: 'v2:one', agentId: FINISHED_AGENT_ID, label: 'audit:sidebar', phase: 'Audit' },
    { type: 'started', key: 'v2:two', agentId: UNREPORTED_AGENT_ID, label: 'synthesize', phase: 'Synthesize' },
    { type: 'result', key: 'v2:one', agentId: FINISHED_AGENT_ID, result: { area: 'sidebar' } },
  ];
  await writeFile(path.join(runDir, 'journal.jsonl'), `${journal.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');

  return sessionPath;
}

test('the workflow agent route reads an agent\'s timeline and status from its run directory', async () => {
  await withProviderServer(async (baseUrl, workspacePath) => {
    const sessionPath = await writeWorkflowRun(workspacePath);
    const now = new Date().toISOString();
    sessionsDb.createSession(WORKFLOW_SESSION_ID, 'claude', workspacePath, 'Workflow session', now, now, sessionPath);

    const agentUrl = (runId: string, agentId: string) =>
      `${baseUrl}/api/providers/sessions/${WORKFLOW_SESSION_ID}/workflows/${runId}/agents/${agentId}`;

    // The SDK streams none of an agent's rows to the parent, so its transcript
    // is the only record of what it did — read on demand, capped like an
    // Agent card's, and settled by the journal beside it.
    const finishedResponse = await fetch(agentUrl(WORKFLOW_RUN_ID, FINISHED_AGENT_ID));
    const finished = (await finishedResponse.json() as { data: WorkflowAgentActivity }).data;
    assert.equal(finishedResponse.status, 200);
    assert.deepEqual(finished.agent, { id: FINISHED_AGENT_ID, label: 'audit:sidebar', model: 'claude-opus-4-1', status: 'completed' });
    assert.equal(finished.activityCount, 2);
    assert.deepEqual(finished.activity.map((entry) => entry.kind), ['tool', 'text']);
    assert.equal(finished.activity[0]?.toolName, 'Grep');
    assert.deepEqual(finished.activity[0]?.toolInput, { pattern: 'useSidebar' });
    assert.deepEqual(finished.activity[0]?.toolResult, { content: 'src/modules/sidebar/useSidebar.ts', isError: false });
    assert.equal(finished.activity[1]?.content, 'One hook owns the sidebar.');

    // A `started` with no `result` or `failed`, and no live run of the session
    // to still be working in: nothing can report for it any more.
    const unreportedResponse = await fetch(agentUrl(WORKFLOW_RUN_ID, UNREPORTED_AGENT_ID));
    const unreported = (await unreportedResponse.json() as { data: WorkflowAgentActivity }).data;
    assert.equal(unreportedResponse.status, 200);
    assert.equal(unreported.agent.status, 'stopped');
    assert.equal(unreported.agent.label, 'synthesize');

    // Both ids name a file under the session directory, so neither may carry
    // anything but the harness's own shapes — not even a well-formed
    // directory that happens to exist.
    for (const [runId, agentId, code] of [
      [`${WORKFLOW_RUN_ID}%2F..`, FINISHED_AGENT_ID, 'INVALID_WORKFLOW_RUN_ID'],
      ['subagents', FINISHED_AGENT_ID, 'INVALID_WORKFLOW_RUN_ID'],
      [WORKFLOW_RUN_ID, '..%2Fjournal', 'INVALID_WORKFLOW_AGENT_ID'],
      [WORKFLOW_RUN_ID, 'aa1e064cf8bd159d', 'INVALID_WORKFLOW_AGENT_ID'],
    ] as const) {
      const response = await fetch(agentUrl(runId, agentId));
      const payload = await response.json() as { error: { code: string } };
      assert.equal(response.status, 400, `${runId}/${agentId}`);
      assert.equal(payload.error.code, code);
    }

    const missingResponse = await fetch(agentUrl(WORKFLOW_RUN_ID, 'a0000000000000000'));
    const missing = await missingResponse.json() as { error: { code: string } };
    assert.equal(missingResponse.status, 404);
    assert.equal(missing.error.code, 'WORKFLOW_AGENT_NOT_FOUND');
  });
});

test('session account switching validates the slot and addresses only the selected session', async (t) => {
  const connect = t.mock.method(sessionsService, 'switchTerminalAccount', async (_sessionId: string, slot: string) => ({
    activeSlot: slot, activeEmail: null, accounts: [],
  }));
  await withProviderServer(async (baseUrl) => {
    const pick = (body: unknown) => fetch(`${baseUrl}/api/providers/sessions/original/terminal-account`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal((await pick({ slot: '' })).status, 400);
    assert.equal(connect.mock.callCount(), 0);
    const response = await pick({ slot: 'second' });
    assert.equal(response.status, 200);
    assert.deepEqual(connect.mock.calls[0].arguments, ['original', 'second']);
    assert.equal((await response.json() as { data: { activeSlot: string } }).data.activeSlot, 'second');
  });
});

test('terminal resource controls reject non-owners and invalid actions', async () => {
  await withProviderServer(async base => {
    const url = base + '/api/providers';
    assert.equal((await fetch(url + '/terminal-resources')).status, 403);
    const change = (action: string) => fetch(url + '/sessions/example/terminal-power', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
    });
    assert.equal((await change('kill')).status, 400);
    assert.equal((await change('sleep')).status, 403);
    assert.equal((await change('wake')).status, 409);
    assert.equal((await fetch(url + '/terminal-resources/automatic', { method: 'POST' })).status, 403);
  });
});
