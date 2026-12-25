import { existsSync } from 'node:fs';
import http from 'node:http';
import type { IncomingMessage, OutgoingHttpHeaders } from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

import { Router, static as serveStatic } from 'express';

import { userDb } from '@/modules/database/index.js';
import { createLingerService } from '@/modules/linger/linger.service.js';
import { createLingerSpeechService } from '@/modules/linger/linger-speech.service.js';

function sameOrigin(request: IncomingMessage) {
  try {
    const origin = new URL(request.headers.origin ?? '');
    return ['http:', 'https:'].includes(origin.protocol) && origin.host === request.headers.host;
  } catch {
    return false;
  }
}

function proxyHeaders(request: IncomingMessage, token: string, origin: URL) {
  const headers = { ...request.headers, host: origin.host, origin: origin.origin, cookie: `teamhub_session=${token}` };
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !['authorization', 'x-api-key', 'proxy-authorization', 'forwarded', 'referer'].includes(name)
    && !name.startsWith('x-forwarded-'),
  ));
}

/** Used by the CloudCLI server to serve the original Linger bundle and forward authorized product traffic. */
export function createLingerWebGateway(secret: string, address = 'http://localhost:3000', env = process.env) {
  const linger = createLingerService(secret, address, env);
  const web = linger.nativeWeb;
  if (!web) return undefined;
  const origin = new URL(linger.origin);
  const upstreamRequest = origin.protocol === 'https:' ? https.request : http.request;
  const router = Router();
  const synthesizeReply = createLingerSpeechService(linger.request, env.CLOUDCLI_LINGER_SPEECH_URL,
    env.CLOUDCLI_LINGER_SPEECH_FALLBACK_URL);

  function getSession(request: IncomingMessage) {
    const owner = linger.nativeOwner(request.headers.cookie);
    if (owner === undefined || !userDb.getUserById(owner)) return undefined;
    const token = linger.readSession(String(owner), request.headers.cookie);
    return token ? { owner, token } : undefined;
  }

  router.use((request, response, next) => {
    const session = getSession(request);
    if (!session) {
      response.set('Cache-Control', 'no-store');
      if (request.method === 'GET' && request.accepts('html') && !request.path.startsWith('/v0/')) {
        response.redirect(web.launcher);
        return;
      }
      response.status(401).json({ error: { code: 'LINGER_SESSION_REQUIRED', message: 'Open Linger from CloudCLI.' } });
      return;
    }
    response.locals.lingerSession = session;
    next();
  });

  router.get('/speech/:tenant/:room/:messageId', async (request, response) => {
    const { tenant, room, messageId } = request.params;
    response.set('Cache-Control', 'private, no-store');
    if (![tenant, room, messageId].every(id => /^[\w-]{1,128}$/.test(id))) return response.sendStatus(404);
    const part = request.query.part ?? '0';
    if (typeof part !== 'string' || (part !== 'count' && !/^\d{1,4}$/.test(part))) return response.sendStatus(404);
    try {
      const result = await synthesizeReply(tenant, room, messageId, response.locals.lingerSession.token,
        part === 'count' ? part : Number(part));
      if (result.status !== 200) return response.sendStatus(result.status);
      if ('count' in result) return response.json({ count: result.count });
      const { audio } = result;
      response.type('audio/mpeg').set('Accept-Ranges', 'bytes');
      if (result.engine) response.set('X-Linger-Speech-Engine', result.engine);
      const ranges = request.range(audio.length);
      if (ranges === -1) return response.set('Content-Range', `bytes */${audio.length}`).status(416).end();
      if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
        const [{ start, end }] = ranges;
        return response.set('Content-Range', `bytes ${start}-${end}/${audio.length}`).status(206).send(audio.subarray(start, end + 1));
      }
      return response.send(audio);
    } catch {
      return response.sendStatus(503);
    }
  });

  router.use((request, response, next) => {
    if (!request.path.startsWith('/v0/')) return next();
    const target = new URL(request.url, origin);
    if (target.origin !== origin.origin || !target.pathname.startsWith('/v0/')
      || /%(?:2f|5c)/i.test(target.pathname)
      || target.pathname === '/v0/auth/login') return response.sendStatus(404);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !sameOrigin(request)) return response.sendStatus(403);
    const { token, owner } = response.locals.lingerSession;
    const proxy = upstreamRequest(target, { method: request.method, headers: proxyHeaders(request, token, origin) }, upstream => {
      const headers: OutgoingHttpHeaders = { ...upstream.headers, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
      delete headers['set-cookie'];
      delete headers['access-control-allow-origin'];
      delete headers['access-control-allow-credentials'];
      const cookies = upstream.headers['set-cookie'] ?? [];
      const rotated = linger.upstreamCookie(cookies);
      const secure = request.secure || request.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https';
      const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, secure };
      if (rotated) {
        response.cookie(linger.cookieName, linger.signSession(String(owner), rotated), {
          ...cookieOptions, path: '/', maxAge: 7 * 86400000,
        });
      } else if (target.pathname === '/v0/auth/logout' && upstream.statusCode && upstream.statusCode < 300) {
        response.clearCookie(linger.cookieName, { ...cookieOptions, path: '/' });
        response.clearCookie(linger.nativeCookieName, { ...cookieOptions, path: web.path });
      }
      const mediaType = String(upstream.headers['content-type'] ?? '');
      if (/^(text\/html|image\/svg\+xml)(?:[;\s]|$)/i.test(mediaType)) headers['content-security-policy'] = 'sandbox';
      if (upstream.headers.location) {
        try {
          const location = new URL(upstream.headers.location, origin);
          if (location.origin === origin.origin) headers.location = web.path + location.pathname + location.search + location.hash;
        } catch {
          delete headers.location;
        }
      }
      response.writeHead(upstream.statusCode ?? 502, headers);
      upstream.pipe(response);
      upstream.on('error', () => response.destroy());
    });
    proxy.on('error', () => {
      if (!response.headersSent) response.sendStatus(502);
      else response.destroy();
    });
    response.on('close', () => proxy.destroy());
    request.pipe(proxy);
  });

  router.get(/^\/assets\/[\w.-]+\.(?:js|css)$/, (request, response, next) => {
    response.vary('Accept-Encoding');
    const encoding = request.acceptsEncodings('br', 'gzip');
    if (!encoding) return next();
    const asset = join(web.directory, request.path);
    const compressed = asset + (encoding === 'br' ? '.br' : '.gz');
    if (!existsSync(compressed)) return next();
    response.type(request.path.endsWith('.js') ? 'application/javascript' : 'text/css').set('Content-Encoding', encoding)
      .sendFile(compressed, { maxAge: '1h' });
  });

  router.use(serveStatic(web.directory, { index: false, redirect: false, maxAge: '1h' }));
  router.get('*', (request, response) => {
    if (request.path === '/login') {
      response.set('Cache-Control', 'no-store').redirect(web.launcher);
      return;
    }
    if (!request.accepts('html') || request.path.includes('.')) {
      response.sendStatus(404);
      return;
    }
    response.set('Cache-Control', 'no-store').sendFile(join(web.directory, 'index.html'));
  });

  return {
    mount: web.mount,
    router,
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
      const path = request.url?.split('?')[0];
      if (path !== web.mount + '/document-collaboration') return false;
      const session = getSession(request);
      if (!session || !sameOrigin(request)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return true;
      }
      const target = new URL(request.url!.slice(web.mount.length), origin);
      const proxy = upstreamRequest(target, { headers: proxyHeaders(request, session.token, origin) });
      proxy.on('upgrade', (response, upstream, upstreamHead) => {
        const headers = response.rawHeaders.reduce<string[]>((lines, value, index, all) => {
          if (index % 2 === 0 && value.toLowerCase() !== 'set-cookie') lines.push(`${value}: ${all[index + 1]}`);
          return lines;
        }, []);
        socket.write(['HTTP/1.1 101 Switching Protocols', ...headers, '', ''].join('\r\n'));
        if (upstreamHead.length) socket.write(upstreamHead);
        if (head.length) upstream.write(head);
        upstream.on('error', () => socket.destroy());
        socket.on('error', () => upstream.destroy());
        socket.pipe(upstream).pipe(socket);
      });
      proxy.on('response', response => {
        response.resume();
        socket.end(`HTTP/1.1 ${response.statusCode ?? 502} Upgrade Failed\r\nConnection: close\r\n\r\n`);
      });
      proxy.on('error', () => socket.destroy());
      socket.once('close', () => proxy.destroy());
      proxy.end();
      return true;
    },
  };
}
