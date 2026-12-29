import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import Database from 'better-sqlite3';

import { codexQueueCounts, codexQueuePreview } from '@/modules/providers/list/codex/codex-terminal-queue.service.js';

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
