import { randomBytes } from 'node:crypto';
import http, { type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

const mount = '/host-panel';
const root = '/cloudcli' + mount;
const socketPath = '/run/cloudcli-cockpit.sock';
const lifetime = 180_000;
type Session = { origin: string; cookies: Map<string, string>; streams: Set<Duplex>; timer: NodeJS.Timeout };

/** Private transport shared by the host panel HTTP handler and WebSocket upgrade hook. */
export function cockpitTransport() {
  const sessions = new Map<string, Session>();
  function revoke(key: string) {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    clearTimeout(session.timer);
    for (const stream of session.streams) stream.destroy();
  }
  function keyFor(req: IncomingMessage) {
    return req.headers.cookie?.match(/(?:^|;\s*)cc_panel=([a-f0-9]{64})(?:;|$)/)?.[1] ?? '';
  }
  function access(req: IncomingMessage) {
    const session = sessions.get(keyFor(req));
    if (!session || new URL(session.origin).host !== req.headers.host ||
        (req.headers.origin && req.headers.origin !== session.origin) ||
        req.headers['sec-fetch-site'] === 'cross-site') return;
    return session;
  }
  function authorize(req: IncomingMessage, res: ServerResponse, action: string) {
    const origin = req.headers.origin ?? '';
    const local = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);
    if ((!local && !origin.startsWith('https://')) || origin !== (local ? 'http://' : 'https://') + req.headers.host) {
      res.writeHead(403).end(); return;
    }
    const previous = access(req);
    let key = keyFor(req);
    if (action === 'renew' && !previous) { res.writeHead(401).end(); return; }
    if (action === 'renew') previous?.timer.refresh();
    else {
      if (previous) revoke(key);
      key = '';
      if (action === 'open') {
        if (sessions.size >= 24) { res.writeHead(429).end(); return; }
        key = randomBytes(32).toString('hex');
        sessions.set(key, { origin, cookies: new Map(), streams: new Set(),
          timer: setTimeout(() => revoke(key), lifetime).unref() });
      }
    }
    res.setHeader('Set-Cookie', 'cc_panel=' + key + '; Path=' + root + '/; HttpOnly; SameSite=Strict; Max-Age=' +
      (key ? lifetime / 1000 : 0) + (local ? '' : '; Secure'));
    res.writeHead(204).end();
  }

  // Only Cockpit headers reach the private socket. Keep its authentication cookies in memory.
  function forward(req: IncomingMessage, session: Session, upgrade: boolean) {
    const headers: OutgoingHttpHeaders = { host: 'localhost', origin: 'http://localhost' };
    for (const name of ['accept', 'accept-language', 'content-type', 'content-length', 'range', 'if-none-match',
      'x-authorize', 'x-login-wanted', 'x-superuser', 'x-ssh-connect-unknown-hosts', 'x-cockpit-csrf-token']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    if (req.headers.authorization && /^(Basic|X-Conversation|Negotiate) /i.test(req.headers.authorization)) {
      headers.authorization = req.headers.authorization;
    }
    headers.cookie = [...session.cookies.values()].join('; ');
    if (upgrade) {
      headers.connection = 'Upgrade';
      headers.upgrade = 'websocket';
      for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
        if (req.headers[name]) headers[name] = req.headers[name];
      }
    }
    return http.request({ socketPath, method: req.method, path: '/cloudcli' + req.url, headers, agent: false });
  }

  function handle(req: IncomingMessage, res: ServerResponse) {
    const session = access(req);
    if (!session) { res.writeHead(401).end(); return; }
    const proxy = forward(req, session, false);
    proxy.on('response', reply => {
      for (const cookie of reply.headers['set-cookie'] ?? []) {
        const pair = cookie.split(';')[0];
        session.cookies.set(pair.split('=')[0], pair);
      }
      const headers = { ...reply.headers };
      delete headers['set-cookie'];
      delete headers.connection;
      delete headers['transfer-encoding'];
      const policy = headers['content-security-policy'];
      if (typeof policy === 'string') headers['content-security-policy'] = policy.replaceAll('http://localhost', session.origin)
        .replaceAll('ws://localhost', session.origin.replace(/^http/, 'ws'));
      if (headers.location?.startsWith('http://localhost/')) headers.location = headers.location.slice(16);
      headers['cache-control'] = 'no-store';
      res.writeHead(reply.statusCode ?? 502, headers);
      reply.on('error', () => res.destroy()).pipe(res);
    });
    proxy.on('error', () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    res.once('close', () => proxy.destroy());
    req.pipe(proxy);
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    if (!req.url?.startsWith(mount + '/')) return false;
    const session = access(req);
    if (!session || req.headers.origin !== session.origin || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return true;
    }
    const proxy = forward(req, session, true);
    session.streams.add(socket);
    socket.once('close', () => { session.streams.delete(socket); proxy.destroy(); });
    socket.on('error', () => proxy.destroy());
    proxy.on('upgrade', (reply, upstream, extra) => {
      const headers = reply.rawHeaders.flatMap((value, i, all) => i % 2 ? [] : [value + ': ' + all[i + 1]]);
      socket.write(['HTTP/1.1 101 Switching Protocols', ...headers, '', ''].join('\r\n'));
      if (extra.length) socket.write(extra);
      if (head.length) upstream.write(head);
      upstream.on('error', () => socket.destroy());
      socket.once('close', () => upstream.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    proxy.on('error', () => socket.destroy());
    proxy.on('response', reply => { reply.resume(); socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n'); });
    proxy.end();
    return true;
  }
  return { mount, authorize, handle, upgrade };
}
