import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import type { AppError } from '@/shared/utils.js';

import { createAgentModelsService } from '../services/agent-models.service.js';
import { createSettingsRouter } from '../settings.routes.js';
import type { createSettingsService } from '../settings.service.js';

test('native model routes are owner-scoped and validate inputs before accessing the host', async (context) => {
  const app = express();
  const modelService = createAgentModelsService({ hostname: 'route-fixture' });
  const status = { hostname: 'route-fixture', hasSavedKey: false, agents: [] };
  context.mock.method(modelService, 'status', () => status);
  const apply = context.mock.method(modelService, 'apply', (_input: Parameters<typeof modelService.apply>[0]) => ({
    ...status, results: [],
  }));
  const ordinarySettings = {} as ReturnType<typeof createSettingsService>;
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { id: Number(req.get('x-test-user')) } });
    next();
  }, createSettingsRouter(ordinarySettings, modelService, () => 1));
  app.use((error: AppError, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error.statusCode).json({ code: error.code });
  });
  const server = app.listen(0, '127.0.0.1');
  context.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}/agent-models`;
  const post = (route: string, user: string, body: unknown) => fetch(`${baseUrl}/${route}`, {
    method: 'POST',
    headers: { 'x-test-user': user, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  const host = await fetch(baseUrl, { headers: { 'x-test-user': '1' } });
  assert.equal(host.status, 200);
  assert.equal(host.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await host.json(), status);

  const valid = { agents: ['claude', 'openclaw', 'dsh'], model: 'deepseek-flash', apiKey: 'fake-key' };
  assert.equal((await post('apply', '2', valid)).status, 403);
  assert.equal((await post('apply', '1', { ...valid, agents: ['dsh', 'dsh'] })).status, 400);
  assert.equal((await post('apply', '1', { ...valid, model: 'unknown' })).status, 400);
  assert.equal((await post('apply', '1', { ...valid, agents: ['codex'] })).status, 400);
  assert.equal((await post('apply', '1', { ...valid, apiKey: 'header\ninvalid' })).status, 400);
  assert.equal((await post('restore', '1', { agent: '../codex' })).status, 400);
  assert.equal(apply.mock.calls.length, 0);
  assert.equal((await post('apply', '1', valid)).status, 200);
  const validCall = apply.mock.calls[0];
  assert.ok(validCall);
  assert.deepEqual(validCall.arguments[0], valid);
});
