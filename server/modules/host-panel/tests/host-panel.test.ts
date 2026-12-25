import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import { installHostPanel } from '../index.js';

test('host metrics and panel sessions are restricted to the owner and the originating workspace', async t => {
  const app = express();
  installHostPanel(app, (req, res, next) => {
    if (!req.headers.authorization) { res.sendStatus(401); return; }
    Object.assign(req, {user: {id: req.headers.authorization === 'Bearer owner' ? 1 : 2}});
    next();
  }, () => 1);
  const server = createServer(app).listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const path = origin + '/host-panel/';
  const auth = { authorization: 'Bearer owner', origin };
  assert.equal((await fetch(path)).status, 401);
  assert.equal((await fetch(origin + '/api/host-metrics', {headers:{authorization:'Bearer other'}})).status, 403);
  const metrics = await (await fetch(origin + '/api/host-metrics', { headers: auth })).json() as { cpu: number; disk: { total: number }; memory: { used: number } };
  assert.ok(metrics.cpu >= 0 && metrics.cpu <= 100 && metrics.disk.total > 0 && metrics.memory.used > 0);
  const post = (action: string, headers: Record<string,string>) => fetch(path + '_session/' + action, {method:'POST', headers});
  assert.equal((await post('open', {...auth, origin:'https://example.org'})).status, 403);
  const response = await post('open', auth);
  assert.equal(response.status, 204);
  const set = response.headers.get('set-cookie')!;
  assert.match(set, /HttpOnly; SameSite=Strict/);
  const headers = {...auth, cookie: set.split(';')[0]};
  assert.equal((await post('renew', headers)).status, 204);
  assert.equal((await post('close', headers)).status, 204);
  assert.equal((await post('renew', headers)).status, 401);
});
