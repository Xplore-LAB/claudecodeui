import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import { AppError } from '@/shared/utils.js';

import { createAuthRouter } from '../auth.routes.js';
import { createAuthService } from '../auth.service.js';

test('key login validates the request body and returns a session only for the configured key', async () => {
  const service = createAuthService({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('Existing accounts must be reused'); },
      getUserByUsername: () => undefined,
      getFirstUser: () => ({ id: 7, username: 'existing-user' }),
      updateLastLogin: () => undefined,
    },
    transaction: { begin() {}, commit() {}, rollback() {} },
    hashPassword: async () => 'unused',
    comparePassword: async (key, hash) => key === 'example-key' && hash === 'configured-hash',
    generateToken: () => 'session-token',
    accessKeyHash: 'configured-hash',
  });
  const app = express().use(express.json());
  app.use('/auth', createAuthRouter(service, (_req, res) => { res.sendStatus(401); }));
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (!(error instanceof AppError)) throw error;
    res.status(error.statusCode).json({ success: false, error: { code: error.code } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
  const login = (body?: unknown) => fetch(`${baseUrl}/key-login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  try {
    const status = await fetch(`${baseUrl}/status`).then((r) => r.json()) as { accessKeyEnabled: boolean };
    assert.equal(status.accessKeyEnabled, true);
    assert.equal((await login()).status, 400);
    assert.equal((await login({ accessKey: [] })).status, 400);
    const invalid = await login({ accessKey: 'wrong-key' });
    assert.equal(invalid.status, 401);
    const errorPayload = await invalid.json() as { error: { code: string } };
    assert.equal(errorPayload.error.code, 'AUTH_ACCESS_KEY_INVALID');
    const valid = await login({ accessKey: 'example-key' });
    assert.equal(valid.status, 200);
    assert.equal(valid.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await valid.json(), {
      success: true, user: { id: 7, username: 'existing-user' }, token: 'session-token',
    });
    assert.equal((await fetch(`${baseUrl}/user`)).status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
