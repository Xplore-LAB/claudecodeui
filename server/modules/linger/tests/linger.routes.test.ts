import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import express from 'express';

import { createLingerRoutes } from '@/modules/linger/index.js';
import { createLingerSpeechService } from '@/modules/linger/linger-speech.service.js';

function listen(server: Server) {
  return new Promise<string>(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert.ok(address && typeof address === 'object');
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

test('Linger speech accepts only committed personal-agent replies and sends only readable text to the worker', async t => {
  const audio = Buffer.from('fixture audio');
  const synthesized: unknown[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk.toString();
    synthesized.push(JSON.parse(body));
    response.setHeader('Content-Type', 'audio/mpeg');
    response.end(audio);
  });
  const worker = await listen(server);
  t.after(() => server.close());

  const reply = {
    id: 'reply', tenant_id: 'tenant', room_id: 'personal', message_kind: 'conversation',
    author: { id: 'another-me', kind: 'agent' },
    segments: [
      { type: 'text', content: '**你好。** [好消息](https://example.test)\n```sh\necho hidden\n```' },
      { type: 'document', content: 'internal file path' },
    ],
  };
  const readMessages = async (path: string, { token }: { token: string }) => {
    assert.equal(token, 'linked-account-session');
    if (path.endsWith('/another-me')) return Response.json({ room_id: 'personal', agent_actor_id: 'another-me' });
    assert.match(path, /^\/v0\/rooms\/personal\/messages\//);
    if (path.endsWith('/human')) return Response.json({ ...reply, id: 'human', author: { id: 'human', kind: 'human' } });
    if (path.endsWith('/other-agent')) return Response.json({ ...reply, id: 'other-agent', author: { id: 'other-agent', kind: 'agent' } });
    if (path.endsWith('/long')) return Response.json({ ...reply, id: 'long', segments: [
      { type: 'text', content: '甲'.repeat(100) + '乙'.repeat(100) + '丙'.repeat(3) },
    ] });
    return Response.json(reply);
  };
  const render = createLingerSpeechService(readMessages, worker);

  assert.deepEqual(await render('tenant', 'group', 'reply', 'linked-account-session'), { status: 404 });
  assert.deepEqual(await render('tenant', 'personal', 'human', 'linked-account-session'), { status: 404 });
  assert.deepEqual(await render('tenant', 'personal', 'other-agent', 'linked-account-session'), { status: 404 });
  assert.deepEqual(synthesized, []);
  assert.deepEqual(await render('tenant', 'personal', 'reply', 'linked-account-session'), { status: 200, audio });
  assert.deepEqual(synthesized, [{ text: '你好。 好消息' }]);
  assert.deepEqual(await render('tenant', 'personal', 'long', 'linked-account-session', 'count'), { status: 200, count: 3 });
  assert.deepEqual(await render('tenant', 'personal', 'long', 'linked-account-session', 3), { status: 404 });
  assert.deepEqual(await render('tenant', 'personal', 'long', 'linked-account-session', 0), { status: 200, audio });
  assert.deepEqual(await render('tenant', 'personal', 'long', 'linked-account-session', 1), { status: 200, audio });
  assert.deepEqual(await render('tenant', 'personal', 'long', 'linked-account-session', 2), { status: 200, audio });
  assert.equal(synthesized.slice(1).map(item => (item as { text: string }).text).join(''), '甲'.repeat(100) + '乙'.repeat(100) + '丙'.repeat(3));

  const unavailable = createServer((_request, response) => response.writeHead(503).end());
  const primary = await listen(unavailable);
  t.after(() => unavailable.close());
  const withFallback = createLingerSpeechService(readMessages, primary, worker);
  assert.deepEqual(await withFallback('tenant', 'personal', 'reply', 'linked-account-session'), { status: 200, audio });
});

test('the Linger bridge isolates accounts and forwards only supported authenticated operations', async t => {
  const configDirectory = await mkdtemp(join(tmpdir(), 'cloudcli-linger-test-'));
  const passwordFile = join(configDirectory, 'password');
  await writeFile(passwordFile, 'fixture-password\n', { mode: 0o600 });
  t.after(() => rm(configDirectory, { recursive: true, force: true }));

  const token = 'a'.repeat(64);
  const calls: { url?: string; origin?: string; key?: string | string[] }[] = [];
  const logins: unknown[] = [];
  const provider = createServer(async (request, response) => {
    calls.push({ url: request.url, origin: request.headers.origin, key: request.headers['idempotency-key'] });
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/healthz') {
      return response.end(JSON.stringify({ ok: true, service: 'linger-web' }));
    }
    if (request.url === '/v0/auth/login') {
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      logins.push(JSON.parse(body));
      response.setHeader('Set-Cookie', `teamhub_session=${token}; Path=/; HttpOnly`);
      return response.end('{}');
    }
    assert.equal(request.headers.cookie, `teamhub_session=${token}`);
    if (request.url?.endsWith('/uploads')) {
      assert.match(request.headers['content-type'] ?? '', /^multipart\/form-data; boundary=/);
      let payload = '';
      for await (const chunk of request) payload += chunk.toString();
      assert.match(payload, /filename="fixture.md"/);
      assert.match(payload, /Fixture contents/);
      response.statusCode = 201;
    }
    if (request.url?.endsWith('/content')) {
      response.setHeader('Content-Type', 'text/html');
      return response.end('<p>Fixture contents</p>');
    }
    response.end(JSON.stringify({ items: [{ id: 'upstream' }] }));
  });
  const upstream = await listen(provider);
  t.after(() => provider.close());

  const app = express();
  app.use(express.json());
  app.use('/api/linger', (request, response, next) => {
    if (!request.get('x-test-user')) {
      response.sendStatus(401);
      return;
    }
    Object.assign(request, { user: { id: request.get('x-test-user') } });
    next();
  }, createLingerRoutes('test-only-session-signing-key', upstream, {
    CLOUDCLI_LINGER_AUTO_USER_ID: '1',
    CLOUDCLI_LINGER_AUTO_IDENTIFIER: 'linked@linger.local',
    CLOUDCLI_LINGER_PASSWORD_FILE: passwordFile,
  }));
  const server = createServer(app);
  const origin = (await listen(server)) + '/api/linger';
  t.after(() => server.close());

  assert.equal((await fetch(origin + '/status')).status, 401);
  const user = { 'x-test-user': '1' };
  assert.equal((await fetch(origin + '/data/tenants', { headers: user })).status, 401);
  const loggedIn = await fetch(origin + '/login', {
    method: 'POST',
    headers: { ...user, 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: 'test@linger.local', password: 'test-password' }),
  });
  assert.equal(loggedIn.status, 200);
  const setCookie = loggedIn.headers.get('set-cookie')!;
  assert.match(setCookie, /^cloudcli_linger=/);
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  assert.doesNotMatch(setCookie, /teamhub_session=/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await fetch(origin + '/data/tenants', { headers: { cookie, 'x-test-user': '2' } })).status, 401);
  assert.equal((await fetch(origin + '/data/auth/logout', { headers: { ...user, cookie } })).status, 404);
  assert.equal((await fetch(origin + '/data/internal/secrets', { headers: { ...user, cookie } })).status, 404);
  const data = await fetch(origin + '/data/tenants', { headers: { ...user, cookie } });
  assert.deepEqual(await data.json(), { items: [{ id: 'upstream' }] });
  assert.equal(data.headers.get('cache-control'), 'no-store');
  assert.equal(calls.at(-1)?.origin, upstream);
  const posted = await fetch(origin + '/data/rooms/room_1/messages', {
    method: 'POST',
    headers: { ...user, cookie, 'Content-Type': 'application/json', 'Idempotency-Key': 'fixture-1' },
    body: JSON.stringify({ raw_message: 'fixture' }),
  });
  assert.equal(posted.status, 200);
  assert.equal(calls.at(-1)?.key, 'fixture-1');
  const form = new FormData();
  form.set('content', new Blob(['Fixture contents']), 'fixture.md');
  const uploaded = await fetch(origin + '/data/tenants/tenant_1/documents/uploads', {
    method: 'POST', headers: { ...user, cookie, 'Idempotency-Key': 'fixture-2' }, body: form,
  });
  assert.equal(uploaded.status, 201);
  assert.equal(calls.at(-1)?.key, 'fixture-2');
  const download = await fetch(origin + '/data/document-versions/version_1/content', { headers: { ...user, cookie } });
  assert.equal(download.headers.get('content-type'), 'application/octet-stream');
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await download.text(), '<p>Fixture contents</p>');
  const loggedOut = await fetch(origin + '/logout', { method: 'POST', headers: { ...user, cookie } });
  assert.equal(loggedOut.status, 200);
  assert.match(loggedOut.headers.get('set-cookie')!, /cloudcli_linger=;/);
  assert.equal(calls.at(-1)?.url, '/v0/auth/logout');

  const eligible = { ...user, Authorization: 'Bearer fixture' };
  const unrelated = { ...eligible, 'x-test-user': '2' };
  const status = { online: true, localOrigin: upstream };
  assert.deepEqual(await (await fetch(origin + '/status', { headers: eligible })).json(), { ...status, autoConnect: true });
  assert.deepEqual(await (await fetch(origin + '/status', { headers: unrelated })).json(), { ...status, autoConnect: false });
  assert.equal((await fetch(origin + '/connect', { method: 'POST' })).status, 401);
  assert.equal((await fetch(origin + '/connect?token=fixture', { method: 'POST', headers: user })).status, 403);
  assert.equal((await fetch(origin + '/connect', { method: 'POST', headers: unrelated })).status, 403);
  assert.equal(logins.length, 1);
  const connected = await fetch(origin + '/connect', {
    method: 'POST',
    headers: { ...eligible, 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ identifier: 'client-input@linger.local', password: 'client-input' }),
  });
  assert.equal(connected.status, 200);
  assert.match(connected.headers.get('set-cookie')!, /HttpOnly; Secure; SameSite=Strict/);
  assert.deepEqual(logins[1], { identifier: 'linked@linger.local', password: 'fixture-password' });
  assert.deepEqual(await connected.json(), { connected: true });
  const connectedCookie = connected.headers.get('set-cookie')!.split(';')[0];
  assert.equal((await fetch(origin + '/connect', { method: 'POST', headers: { ...eligible, cookie: connectedCookie } })).status, 200);
  assert.equal(logins.length, 2);

  await chmod(passwordFile, 0o644);
  assert.equal((await fetch(origin + '/connect', { method: 'POST', headers: eligible })).status, 503);
  assert.equal(logins.length, 2);
});

test('the Linger upstream is restricted to a loopback origin', () => {
  assert.throws(() => createLingerRoutes('test-secret', 'https://example.com'));
  assert.throws(() => createLingerRoutes('test-secret', 'http://localhost:3000/v0'));
});
