import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { appConfigDb, closeConnection, initializeDatabase } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';
import { deliverTerminalMessageOnce } from '@/modules/providers/services/terminal-message-receipts.service.js';

async function withDatabase(run: () => Promise<void>) {
  const previous = process.env.DATABASE_PATH;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'terminal-receipts-'));
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  try { await run(); }
  finally {
    closeConnection();
    if (previous === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previous;
    await rm(directory, { recursive: true, force: true });
  }
}

const input = { sessionId: 'session-one', projectPath: '/workspace', provider: 'codex', requestId: 'request-one', message: '继续研究\n先检查机制' };

test('concurrent/reloaded retries deliver once and retain a stable server receipt without prompt text', async () => {
  await withDatabase(async () => {
    let finish: () => void = () => {};
    let calls = 0;
    const deliver = async () => { calls++; await new Promise<void>((resolve) => { finish = resolve; }); };
    const first = deliverTerminalMessageOnce(input, deliver);
    const second = deliverTerminalMessageOnce(input, deliver);
    assert.equal(calls, 1);
    const stored = appConfigDb.get('terminal-message:session-one:request-one')!;
    assert.equal(JSON.parse(stored).status, 'dispatching');
    assert.equal(stored.includes(input.message), false);
    finish();
    const [one, two] = await Promise.all([first, second]);
    assert.deepEqual(one, two);
    closeConnection();
    await initializeDatabase();
    const restored = await deliverTerminalMessageOnce(input, deliver);
    assert.deepEqual(restored, one);
    assert.equal(calls, 1);
  });
});

test('a lost queue response cannot be replayed as a direct send or steering request', async () => {
  await withDatabase(async () => {
    let calls = 0;
    const dispatch = async () => { calls++; };
    const initial = await deliverTerminalMessageOnce({ ...input, followUp: 'queue' }, dispatch);
    assert.equal(initial.queued, true);
    closeConnection();
    await initializeDatabase();
    assert.deepEqual(await deliverTerminalMessageOnce(input, dispatch), initial);
    assert.deepEqual(await deliverTerminalMessageOnce({ ...input, followUp: 'steer' }, dispatch), initial);
    assert.equal(calls, 1);
  });
});

test('an uncertain dispatch is never blindly replayed, including after an in-memory request is gone', async () => {
  await withDatabase(async () => {
    let calls = 0;
    const broken = async () => { calls++; throw new Error('transport disappeared after paste'); };
    await assert.rejects(deliverTerminalMessageOnce(input, broken), { code: 'TERMINAL_DELIVERY_UNCONFIRMED' });
    await assert.rejects(deliverTerminalMessageOnce(input, broken), { code: 'TERMINAL_DELIVERY_UNCONFIRMED' });
    assert.equal(calls, 1);
    appConfigDb.set('terminal-message:session-one:crashed', JSON.stringify({
      digest: createHash('sha256').update(input.message).digest('hex'), status: 'dispatching', submittedAt: Date.now(),
    }));
    await assert.rejects(deliverTerminalMessageOnce({ ...input, requestId: 'crashed' }, broken), { code: 'TERMINAL_DELIVERY_UNCONFIRMED' });
    assert.equal(calls, 1);
  });
});

test('receipt IDs bind the normalized body and session, and invalid input has no dispatch intent', async () => {
  await withDatabase(async () => {
    let calls = 0;
    const deliver = async () => { calls++; };
    await deliverTerminalMessageOnce(input, deliver);
    await deliverTerminalMessageOnce({ ...input, message: input.message.replace('\n', '\r\n') }, deliver);
    assert.equal(calls, 1);
    await assert.rejects(deliverTerminalMessageOnce({ ...input, message: 'different' }, deliver), { code: 'TERMINAL_REQUEST_CONFLICT' });
    await deliverTerminalMessageOnce({ ...input, sessionId: 'session-two' }, deliver);
    assert.equal(calls, 2);
    await assert.rejects(deliverTerminalMessageOnce({ ...input, requestId: 'invalid', message: '\x1bnot text' }, deliver), { code: 'INVALID_TERMINAL_MESSAGE' });
    assert.equal(appConfigDb.get('terminal-message:session-one:invalid'), null);
  });
});

 test('an explicit rejection before paste can be retried with the same identity', async () => {
  await withDatabase(async () => {
    let calls = 0;
    const deliver = async () => {
      calls++;
      if (calls === 1) throw new AppError('Not started', { code: 'TERMINAL_INPUT_FAILED', statusCode: 409, details: { delivery: 'not-started' } });
    };
    await assert.rejects(deliverTerminalMessageOnce(input, deliver), { code: 'TERMINAL_INPUT_FAILED' });
    assert.equal(JSON.parse(appConfigDb.get('terminal-message:session-one:request-one')!).status, 'rejected');
    await deliverTerminalMessageOnce(input, deliver);
    await deliverTerminalMessageOnce(input, deliver);
    assert.equal(calls, 2);
  });
});
