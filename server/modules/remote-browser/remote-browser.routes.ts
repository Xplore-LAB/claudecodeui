import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import type { Duplex } from 'node:stream';

import { Router, static as serveStatic } from 'express';
import type { RequestHandler } from 'express';
import { createWebSocketStream, WebSocketServer } from 'ws';

import { getOpenAiBalance } from './openai-balance.service.js';

/** Used by server startup to serve noVNC and gate desktop access on the owner account. */
export function createRemoteBrowserGateway(directory: string, authenticate: RequestHandler, isOwner: (user: unknown) => boolean) {
  const mount = '/remote-browser';
  const router = Router();
  const tickets = new Map<string, number>();
  const websocketServer = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

  router.get('/openai-balance', authenticate, async (request, response) => {
    if (!isOwner((request as typeof request & { user?: unknown }).user)) {
      response.sendStatus(403);
      return;
    }
    response.set('Cache-Control', 'private, no-store').json(await getOpenAiBalance());
  });

  router.post('/ticket', authenticate, (request, response) => {
    if (!isOwner((request as typeof request & { user?: unknown }).user)) {
      response.sendStatus(403);
      return;
    }
    const now = Date.now();
    for (const [ticket, expiry] of tickets) {
      if (expiry <= now) tickets.delete(ticket);
    }
    if (tickets.size >= 64) {
      response.sendStatus(429);
      return;
    }
    const ticket = randomBytes(24).toString('base64url');
    tickets.set(ticket, now + 30_000);
    response.set('Cache-Control', 'no-store').json({ ticket });
  });

  router.use((request, response, next) => {
    if (request.path !== '/vnc.html' && !/^\/(app|core|vendor)\//.test(request.path)) {
      response.sendStatus(404);
      return;
    }
    response.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "frame-ancestors 'self'",
    });
    next();
  });
  router.use(serveStatic(directory, { fallthrough: false, index: false, redirect: false, cacheControl: false }));

  return {
    mount,
    router,
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const [pathname, query] = (request.url ?? '').split('?', 2);
      if (pathname !== mount + '/socket') return false;
      const origin = request.headers.origin;
      const host = request.headers.host;
      const ticket = new URLSearchParams(query).get('ticket') ?? '';
      const expiry = tickets.get(ticket);
      if (!host || (origin !== 'https://' + host && origin !== 'http://' + host) || !expiry || expiry <= Date.now()) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return true;
      }
      tickets.delete(ticket);
      websocketServer.handleUpgrade(request, socket, head, websocket => {
        const client = createWebSocketStream(websocket);
        const desktop = connect(5906, '127.0.0.1');
        desktop.once('connect', () => client.pipe(desktop).pipe(client));
        desktop.once('error', () => client.destroy());
        desktop.once('close', () => client.destroy());
        client.once('error', () => desktop.destroy());
        client.once('close', () => desktop.destroy());
      });
      return true;
    },
  };
}
