import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import WebSocket from 'ws';

import { createRemoteBrowserGateway } from '../index.js';

test('issues tickets only to the owner and rejects cross-origin or unticketed upgrades', async () => {
  const app = express();
  const gateway = createRemoteBrowserGateway(process.cwd(), (request, response, next) => {
    const identity = request.get('authorization');
    if (!identity) {
      response.sendStatus(401);
      return;
    }
    Object.assign(request, { user: identity });
    next();
  }, identity => identity === 'owner');
  app.use(gateway.mount, gateway.router);
  const server = createServer(app);
  server.on('upgrade', (request, socket, head) => gateway.upgrade(request, socket, head));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + (server.address() as AddressInfo).port;
  const ticketUrl = 'http://' + host + gateway.mount + '/ticket';

  function rejectedUpgrade(query: string, origin: string) {
    return new Promise<number | undefined>((resolve, reject) => {
      const ws = new WebSocket('ws://' + host + gateway.mount + '/socket' + query, { origin });
      ws.once('error', reject);
      ws.once('unexpected-response', (_request, response) => {
        response.resume();
        resolve(response.statusCode);
      });
    });
  }

  try {
    assert.equal((await fetch(ticketUrl, { method: 'POST' })).status, 401);
    assert.equal((await fetch(ticketUrl, { method: 'POST', headers: { Authorization: 'other' } })).status, 403);
    const response = await fetch(ticketUrl, { method: 'POST', headers: { Authorization: 'owner' } });
    assert.ok(response.ok);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { ticket } = await response.json() as { ticket: string };
    assert.match(ticket, /^[a-zA-Z0-9_-]{32}$/);
    assert.equal(await rejectedUpgrade('', 'http://' + host), 401);
    assert.equal(await rejectedUpgrade('?ticket=' + ticket, 'https://other.example'), 401);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
