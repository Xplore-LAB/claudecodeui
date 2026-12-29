import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFile, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import chokidar, { FSWatcher } from 'chokidar';

import { watchSessionFiles } from '@/shared/utils.js';

test('exhausted native watches fall back to polling, including writes during handover', { timeout: 8000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'session-watch-'));
  const existing = path.join(root, 'existing.jsonl');
  const recent = path.join(root, 'new.jsonl');
  const native = new FSWatcher();
  const watch = t.mock.method(chokidar, 'watch');
  watch.mock.mockImplementationOnce(() => native);
  const events: string[] = [];
  await writeFile(existing, 'old');
  await utimes(existing, 1, 1);
  const handle = watchSessionFiles(root, { since: Date.now() - 1000 }, (event, file) => {
    events.push(event + ':' + path.basename(file));
  });
  try {
    await writeFile(recent, 'first');
    native.emit('error', Object.assign(new Error('watch limit'), { code: 'ENOSPC' }));
    const polling = watch.mock.calls[1].result as FSWatcher;
    assert.ok(native.closed);
    assert.ok(polling.options.usePolling);
    await once(polling, 'ready');
    assert.deepEqual(events, ['add:new.jsonl']);
    const change = once(polling, 'change');
    await appendFile(existing, ' continued');
    await change;
    assert.deepEqual(events, ['add:new.jsonl', 'change:existing.jsonl']);
    await handle.close();
    assert.ok(polling.closed);
  } finally {
    await handle.close();
    await rm(root, { recursive: true, force: true });
  }
});
