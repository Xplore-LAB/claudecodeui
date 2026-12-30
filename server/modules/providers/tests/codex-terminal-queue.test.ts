import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { codexQueueCounts, codexQueuePreview } from '@/modules/providers/list/codex/codex-terminal-queue.service.js';
import { AppError } from '@/shared/utils.js';

test('native previews follow order, exclude other conversations and hide injected context', async () => {
  const previous = process.env.CODEX_HOME;
  const home = await mkdtemp(path.join(os.tmpdir(), 'codex-queue-'));
  process.env.CODEX_HOME = home;
  const db = new Database(path.join(home, 'queue_1.sqlite'));
  try {
    assert.equal(codexQueuePreview('a'), undefined);
    db.exec('CREATE TABLE queued_items (id TEXT, thread_id TEXT, payload_json TEXT, queue_order INTEGER)');
    const insert = db.prepare('INSERT INTO queued_items VALUES (?, ?, ?, ?)');
    const message = (text: string) => JSON.stringify({ UserInput: { content: [{ type: 'text', text }] } });
    insert.run('later', 'a', message('second'), 1);
    insert.run('other', 'b', message('unrelated'), 0);
    insert.run('first', 'a', message('<cloudcli-server-browser-v1>context</cloudcli-server-browser-v1>\n\nfirst'), 0);
    assert.deepEqual(codexQueuePreview('a'), [{ id: 'first', preview: 'first' }, { id: 'later', preview: 'second' }]);
    assert.deepEqual(codexQueuePreview('c'), []);
    assert.deepEqual(codexQueueCounts(), new Map([['a', 2], ['b', 1]]));
  } finally {
    db.close();
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
});

test('steering requires an exclusive native claim and restores only confirmed pre-paste rejections', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'codex-promotion-'));
  const original = process.env.PATH;
  const file = path.join(home, 'queue.json');
  const text = '长消息'.repeat(125) + '\nattachment reference';
  const item = (id: string, message: string) => ({
    id, clientUserMessageId: 'client-' + id, input: [{ type: 'text', text: message, text_elements: [] }],
  });
  const list = async () => JSON.parse(await readFile(file, 'utf8')) as ReturnType<typeof item>[];
  try {
    await writeFile(path.join(home, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const {id,method,params:p} = JSON.parse(line);
  if (!id) return;
  let rows = JSON.parse(fs.readFileSync('queue.json'));
  let result = {};
  if (method !== 'initialize' && p.threadId !== 'thread') process.exit(2);
  if (method === 'thread/queue/list') result = { data: rows, nextCursor: null };
  if (method === 'thread/queue/delete') {
    const before = rows.length;
    rows = rows.filter(row => row.id !== p.queuedSubmissionId);
    result.deleted = rows.length < before;
  }
  if (method === 'thread/queue/add') {
    result.queuedSubmission = {id:'restored',input:p.input,clientUserMessageId:p.clientUserMessageId};
    rows.push(result.queuedSubmission);
  }
  if (method === 'thread/queue/reorder') rows = p.queuedSubmissionIds.map(id => rows.find(row => row.id === id));
  if (method !== 'thread/queue/list') fs.writeFileSync('queue.json', JSON.stringify(rows));
  console.log(JSON.stringify({id,result}));
});
`, { mode: 0o700 });
    process.env.PATH = [home, original].join(path.delimiter);
    const pending = item('two', text);
    const other = item('one', 'keep');
    await writeFile(file, JSON.stringify([pending, other]));
    const promote = (id: string, callback: (message: string, claim: () => Promise<void>) => Promise<void>) =>
      codexAppServer.steerQueuedMessage(home, 'thread', id, callback);
    const rejected = new AppError('busy', { code: 'BUSY', details: { delivery: 'not-started' } });
    await assert.rejects(promote('two', async () => { throw rejected; }), { code: 'BUSY' });
    assert.deepEqual(await list(), [pending, other]);
    await assert.rejects(promote('two', async (message, claim) => {
      assert.equal(message, text);
      await claim();
      assert.deepEqual(await list(), [other]);
      throw rejected;
    }), { code: 'BUSY' });
    assert.deepEqual(await list(), [{ ...pending, id: 'restored' }, other]);
    await assert.rejects(promote('restored', async (_, claim) => {
      await claim();
      throw new Error('lost response after paste');
    }), { code: 'TERMINAL_DELIVERY_UNCONFIRMED' });
    assert.deepEqual(await list(), [other]);
    await assert.rejects(promote('restored', async () => assert.fail()), { code: 'TERMINAL_QUEUE_CHANGED' });
    await assert.rejects(promote('one', async (_, claim) => {
      // Another device recalled the item while this request waited for the pane.
      await writeFile(file, '[]');
      await claim();
      assert.fail('must not send');
    }), { code: 'TERMINAL_QUEUE_CHANGED' });
    assert.deepEqual(await list(), []);
    await writeFile(file, JSON.stringify([item('cmd', '/exit')]));
    await assert.rejects(promote('cmd', async () => assert.fail()), { code: 'TERMINAL_QUEUE_UNSUPPORTED' });
    assert.equal((await list())[0].id, 'cmd');
  } finally {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
    await rm(home, { recursive: true, force: true });
  }
});
