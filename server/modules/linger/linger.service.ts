import { constants, existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';

const jwt = createRequire(import.meta.url)('jsonwebtoken') as {
  sign(payload: { token: string }, secret: string, options: {
    subject: string; audience: string; expiresIn: string;
  }): string;
  verify(value: string, secret: string, options: {
    algorithms: string[]; audience?: string; subject?: string;
  }): unknown;
};

const SESSION_COOKIE = 'cloudcli_linger';
const UPSTREAM_COOKIE = 'teamhub_session';
const SESSION_AUDIENCE = 'cloudcli:linger';
const NATIVE_AUDIENCE = 'cloudcli:linger:web';
const NATIVE_COOKIE = 'cloudcli_linger_web';
const TOKEN_PATTERN = /^[a-f0-9]{64}$/;
const id = '[a-zA-Z0-9_-]+';
const paths = {
  GET: [
    '/tenants', '/external-apps',
    `/tenants/${id}/(?:rooms|another-me|personal-wiki(?:/documents)?|local-computers|agents|voice-media-policy|work-items)`,
    `/rooms/${id}/(?:messages|routines|run-statuses)`,
    '/library/documents',
    `/documents/${id}(?:/downloads)?`,
    `/document-versions/${id}(?:/content)?`,
  ],
  POST: [
    `/tenants/${id}/(?:rooms|work-items)`,
    `/tenants/${id}/(?:documents|personal-wiki/documents)/uploads`,
    `/rooms/${id}/(?:messages|routines)`,
  ],
};

const allowedPaths = Object.fromEntries(Object.entries(paths).map(([method, entries]) => [
  method, new RegExp(`^(?:${entries.join('|')})$`),
]));

function findCookie(header: string | undefined, name: string) {
  return header?.split(';').map(value => value.trim()).find(value => value.startsWith(name + '='))?.slice(name.length + 1);
}

/** Used by the Linger routes to forward supported operations to the local service and bind the upstream session to the CloudCLI user. */
export function createLingerService(secret: string, address: string, env: NodeJS.ProcessEnv) {
  const origin = new URL(address);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
    || !['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('CLOUDCLI_LINGER_ORIGIN must be a loopback HTTP(S) origin');
  }
  const linkedUser = env.CLOUDCLI_LINGER_AUTO_USER_ID?.trim();
  const identifier = env.CLOUDCLI_LINGER_AUTO_IDENTIFIER?.trim();
  const passwordFile = env.CLOUDCLI_LINGER_PASSWORD_FILE;
  const linkedAccount = env.VITE_IS_PLATFORM !== 'true' && linkedUser && identifier && passwordFile && isAbsolute(passwordFile)
    ? { linkedUser, identifier, passwordFile } : undefined;
  const appBase = env.VITE_BASE_PATH || '/';
  const directory = env.CLOUDCLI_LINGER_WEB_DIR;
  const nativeWeb = directory && isAbsolute(directory) && /^\/(?:[\w-]+\/)*$/.test(appBase)
    && existsSync(join(directory, 'index.html'))
    ? { directory, mount: '/linger-web', path: appBase + 'linger-web', launcher: appBase + 'linger' }
    : undefined;

  function request(path: string, options: {
    method?: string; token?: string; body?: unknown; idempotencyKey?: string;
    upload?: { contentType: string; bytes: Buffer };
  } = {}) {
    const headers: Record<string, string> = { Origin: origin.origin, Accept: 'application/json' };
    if (options.token) headers.Cookie = `${UPSTREAM_COOKIE}=${options.token}`;
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
    if (options.upload) headers['Content-Type'] = options.upload.contentType;
    else if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const body = options.upload
      ? new Uint8Array(options.upload.bytes)
      : options.body === undefined ? undefined : JSON.stringify(options.body);
    return fetch(new URL(path, origin), {
      headers,
      method: options.method,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.upload ? 60000 : 15000),
    });
  }

  function upstreamCookie(cookies: string[]) {
    return cookies.map(cookie => findCookie(cookie, UPSTREAM_COOKIE))
      .find(cookie => cookie && TOKEN_PATTERN.test(cookie));
  }

  return {
    origin: origin.origin,
    cookieName: SESSION_COOKIE,
    nativeWeb,
    nativeCookieName: NATIVE_COOKIE,
    issueNativeGrant(owner: string, authorization?: string) {
      const bearer = authorization?.match(/^Bearer (\S+)$/i)?.[1];
      if (!nativeWeb || !bearer || env.VITE_IS_PLATFORM === 'true') return undefined;
      const claims = jwt.verify(bearer, secret, { algorithms: ['HS256'] });
      if (!claims || typeof claims !== 'object' || !('userId' in claims) || String(claims.userId) !== owner
        || !('exp' in claims) || typeof claims.exp !== 'number') return undefined;
      const seconds = Math.min(claims.exp - Math.floor(Date.now() / 1000), 7 * 86400);
      if (seconds <= 0) return undefined;
      return {
        value: jwt.sign({ token: '' }, secret, { subject: owner, audience: NATIVE_AUDIENCE, expiresIn: String(seconds) + 's' }),
        maxAge: seconds * 1000,
      };
    },
    nativeOwner(cookies: string | undefined) {
      const value = findCookie(cookies, NATIVE_COOKIE);
      if (!value) return undefined;
      try {
        const claims = jwt.verify(value, secret, { algorithms: ['HS256'], audience: NATIVE_AUDIENCE });
        if (claims && typeof claims === 'object' && 'sub' in claims && typeof claims.sub === 'string' && /^\d+$/.test(claims.sub)) {
          return Number(claims.sub);
        }
      } catch {
        return undefined;
      }
    },
    canAutoConnect(owner: string) {
      return linkedAccount?.linkedUser === owner;
    },
    async linkedCredentials(owner: string) {
      if (linkedAccount?.linkedUser !== owner) throw new Error('No Linger account linked');
      const file = await open(linkedAccount.passwordFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const metadata = await file.stat();
        if (!metadata.isFile() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0 || metadata.size > 1026) {
          throw new Error('Invalid Linger password file');
        }
        const password = (await file.readFile('utf8')).replace(/\r?\n$/, '');
        if (!password || Buffer.byteLength(password) > 1024) throw new Error('Invalid Linger password');
        return { identifier: linkedAccount.identifier, password };
      } finally {
        await file.close();
      }
    },
    isAllowed(method: string, path: string) {
      return allowedPaths[method]?.test(path) ?? false;
    },
    request,
    async health() {
      const response = await request('/healthz');
      if (!response.ok) return false;
      const body = await response.json() as { ok?: boolean; service?: string };
      return body.ok === true && body.service === 'linger-web';
    },
    upstreamSession(response: Response) {
      return upstreamCookie(response.headers.getSetCookie());
    },
    upstreamCookie,
    signSession(owner: string, token: string) {
      return jwt.sign({ token }, secret, { subject: owner, audience: SESSION_AUDIENCE, expiresIn: '7d' });
    },
    readSession(owner: string, cookies: string | undefined) {
      const value = findCookie(cookies, SESSION_COOKIE);
      if (!value) return undefined;
      try {
        const payload = jwt.verify(value, secret, { algorithms: ['HS256'], audience: SESSION_AUDIENCE, subject: owner });
        if (payload && typeof payload === 'object' && 'token' in payload
          && typeof payload.token === 'string' && TOKEN_PATTERN.test(payload.token)) {
          return payload.token;
        }
      } catch {
        // Expiration, tampering and account switches all require a fresh Linger login.
      }
      return undefined;
    },
  };
}
