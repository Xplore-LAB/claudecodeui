import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

import { raw, Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import { createLingerService } from '@/modules/linger/linger.service.js';

function cloudCliUser(request: Request) {
  const id = (request as Request & { user?: { id?: number | bigint | string } }).user?.id;
  return id == null ? '' : String(id);
}

function cookieOptions(request: Request) {
  return { httpOnly: true, sameSite: 'strict' as const, path: '/',
    secure: request.secure || request.get('X-Forwarded-Proto')?.split(',')[0]?.trim() === 'https' };
}

function error(response: Response, status: number, code: string, message: string) {
  response.status(status).json({ error: { code, message } });
}

async function forward(upstream: globalThis.Response, response: Response, download = false) {
  if (upstream.status >= 300 && upstream.status < 400) {
    return error(response, 502, 'LINGER_UNEXPECTED_REDIRECT', 'Linger returned an unexpected redirect.');
  }
  if (download && upstream.status === 202) {
    return error(response, 409, 'LINGER_DOCUMENT_SAVING', 'Linger is saving the document. Try again shortly.');
  }
  if (download && upstream.ok && upstream.body) {
    response.status(upstream.status).set({ 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    const disposition = upstream.headers.get('Content-Disposition');
    response.set('Content-Disposition', disposition && /^attachment(?:;|$)/i.test(disposition) ? disposition : 'attachment');
    const stream = Readable.fromWeb(upstream.body as ReadableStream<Uint8Array>);
    response.once('close', () => stream.destroy());
    stream.once('error', () => response.destroy());
    stream.pipe(response);
    return;
  }
  if (upstream.status === 204) {
    response.status(204).end();
    return;
  }
  if (!upstream.headers.get('Content-Type')?.includes('application/json')) {
    return error(response, 502, 'LINGER_INVALID_RESPONSE', 'Linger returned a non-JSON response.');
  }
  response.status(upstream.status).type('json').send(await upstream.text());
}

/** Mounted by the server entry point after CloudCLI's normal API authentication. */
export function createLingerRoutes(secret: string, address = 'http://localhost:3000', env = process.env) {
  const router = Router();
  const linger = createLingerService(secret, address, env);

  function autoConnectOwner(request: Request) {
    const owner = cloudCliUser(request);
    // The caller must have an authenticated CloudCLI bearer, never a URL token.
    return /^Bearer \S+$/i.test(request.get('Authorization') ?? '') && linger.canAutoConnect(owner) ? owner : '';
  }

  async function connect(request: Request, response: Response, owner: string, credentials: { identifier: string; password: string }, automatic = false) {
    if (!await linger.health()) return error(response, 503, 'LINGER_UNAVAILABLE', 'CloudCLI could not reach the local Linger service.');
    const upstream = await linger.request('/v0/auth/login', { method: 'POST', body: credentials });
    if (!upstream.ok) {
      if (automatic) {
        await upstream.body?.cancel();
        return error(response, 502, 'LINGER_AUTO_CONNECT_FAILED', 'Could not connect to local Linger. Try again.');
      }
      return await forward(upstream, response);
    }
    const token = linger.upstreamSession(upstream);
    await upstream.body?.cancel();
    if (!token) return error(response, 502, 'LINGER_NO_SESSION', 'Linger did not issue a session.');
    // A replacement session revokes the previous session from this browser.
    const previous = linger.readSession(owner, request.headers.cookie);
    if (previous && previous !== token) void linger.request('/v0/auth/logout', { method: 'POST', token }).catch(() => {});
    response.cookie(linger.cookieName, linger.signSession(owner, token), { ...cookieOptions(request), maxAge: 7 * 86400000 });
    response.json({ connected: true });
  }

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/status', async (request, response) => {
    const online = await linger.health().catch(() => false);
    response.json({ online, localOrigin: linger.origin, autoConnect: Boolean(autoConnectOwner(request)),
      ...(linger.nativeWeb ? { nativeAvailable: true } : {}) });
  });

  router.post('/web-session', (request, response) => {
    const native = linger.nativeWeb;
    if (!native) return error(response, 404, 'LINGER_WEB_UNAVAILABLE', 'Linger Web is unavailable.');
    const owner = cloudCliUser(request);
    if (!linger.readSession(owner, request.headers.cookie)) return error(response, 401, 'LINGER_SESSION_REQUIRED', 'Sign in to Linger.');
    try {
      const grant = linger.issueNativeGrant(owner, request.get('Authorization'));
      if (!grant) return error(response, 401, 'CLOUDCLI_SESSION_REQUIRED', 'Sign in to CloudCLI.');
      response.cookie(linger.nativeCookieName, grant.value, { ...cookieOptions(request), path: native.path, maxAge: grant.maxAge });
      response.json({ url: native.path + '/' });
    } catch {
      error(response, 401, 'CLOUDCLI_SESSION_REQUIRED', 'Sign in to CloudCLI.');
    }
  });

  router.post('/web-logout', (request, response) => {
    if (linger.nativeWeb) {
      response.clearCookie(linger.nativeCookieName, { ...cookieOptions(request), path: linger.nativeWeb.path });
    }
    response.sendStatus(204);
  });

  router.post('/connect', async (request, response) => {
    const owner = autoConnectOwner(request);
    if (!owner) return error(response, 403, 'LINGER_ACCOUNT_NOT_LINKED', 'This CloudCLI account is not linked to Linger.');
    if (linger.readSession(owner, request.headers.cookie)) return response.json({ connected: true });
    try {
      await connect(request, response, owner, await linger.linkedCredentials(owner), true);
    } catch {
      error(response, 503, 'LINGER_AUTO_CONNECT_FAILED', 'Could not connect to local Linger. Try again.');
    }
  });

  router.post('/login', async (request, response) => {
    const owner = cloudCliUser(request);
    const { identifier, password } = request.body ?? {};
    if (!owner) return error(response, 401, 'CLOUDCLI_SESSION_REQUIRED', 'Sign in to CloudCLI.');
    if (typeof identifier !== 'string' || !identifier.trim() || identifier.length > 320
      || typeof password !== 'string' || !password || Buffer.byteLength(password) > 1024) {
      return error(response, 400, 'LINGER_INVALID_LOGIN', 'Enter your Linger email and password.');
    }
    try {
      await connect(request, response, owner, { identifier, password });
    } catch {
      error(response, 503, 'LINGER_UNAVAILABLE', 'The Linger service is unavailable.');
    }
  });

  router.post('/logout', async (request, response) => {
    const token = linger.readSession(cloudCliUser(request), request.headers.cookie);
    if (token) await linger.request('/v0/auth/logout', { method: 'POST', token }).catch(() => {});
    response.clearCookie(linger.cookieName, cookieOptions(request));
    response.json({ connected: false });
  });

  router.use('/data', (request, response, next: NextFunction) => {
    if (!linger.isAllowed(request.method, request.path)) {
      return error(response, 404, 'LINGER_ROUTE_NOT_FOUND', 'This Linger operation is not exposed by CloudCLI.');
    }
    const token = linger.readSession(cloudCliUser(request), request.headers.cookie);
    if (!token) return error(response, 401, 'LINGER_SESSION_REQUIRED', 'Sign in to Linger.');
    response.locals.lingerToken = token;
    next();
  }, raw({
    limit: '50mb',
    type: request => request.url?.split('?')[0].endsWith('/uploads') === true
      && /^multipart\/form-data;/i.test(String(request.headers['content-type'])),
  }), async (request, response) => {
    const upload = request.method === 'POST' && request.path.endsWith('/uploads');
    if (upload && !Buffer.isBuffer(request.body)) {
      return error(response, 415, 'LINGER_UPLOAD_FORMAT', 'Use a multipart file upload.');
    }
    try {
      const queryStart = request.url.indexOf('?');
      const query = queryStart === -1 ? '' : request.url.slice(queryStart);
      const upstream = await linger.request('/v0' + request.path + query, {
        method: request.method,
        token: response.locals.lingerToken,
        body: request.method === 'POST' && !upload ? request.body : undefined,
        upload: upload ? { bytes: request.body, contentType: request.get('Content-Type')! } : undefined,
        idempotencyKey: request.get('Idempotency-Key'),
      });
      if (upstream.status === 401) response.clearCookie(linger.cookieName, cookieOptions(request));
      await forward(upstream, response, /\/(?:content|downloads)$/.test(request.path));
    } catch {
      if (!response.headersSent) error(response, 503, 'LINGER_UNAVAILABLE', 'The Linger service is unavailable.');
    }
  });

  return router;
}
