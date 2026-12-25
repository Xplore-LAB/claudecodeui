import assert from 'node:assert/strict';

import { afterEach, test, vi } from 'vitest';

import { api, readWorkspaceDownload, startBrowserDownload } from '@/shared/api';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test('browser download checks the cookie-only response before a single click and keeps the path out of the URL', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ size: 12 }))
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Length': '12', 'Content-Disposition': 'attachment' } }));
  vi.stubGlobal('fetch', request);
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    assert.equal(this.download, '原始文件.tar.gz');
    assert.equal(this.getAttribute('href'), request.mock.calls[1][0]);
    assert.ok(this.isConnected);
  });
  await startBrowserDownload('project', '资料/原始文件.tar.gz');
  assert.equal(click.mock.calls.length, 1);
  const [[url, init], [href, check]] = request.mock.calls;
  assert.match(url, /^\/api\/file-tree\/downloads\/[a-f0-9]{32}\/prepare$/);
  assert.equal(href, url.replace(/prepare$/, 'file'));
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body), { projectId: 'project', path: '资料/原始文件.tar.gz' });
  assert.equal(check.method, 'HEAD');
  assert.equal(check.credentials, 'same-origin');
  assert.equal(check.headers, undefined);
});

test('missing cookies or an HTML response never trigger a file save', async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ size: 10 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(Response.json({ size: 10 }))
    .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Type': 'text/html', 'Content-Length': '10' } }));
  vi.stubGlobal('fetch', request);
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await assert.rejects(startBrowserDownload('project', 'a.zip'), { status: 401 });
  await assert.rejects(startBrowserDownload('project', 'a.zip'), { status: 412 });
  assert.equal(click.mock.calls.length, 0);
});

function interval(text: string, start: number, size: number, etag = '"first"') {
  return new Response(text, {
    status: 206,
    headers: { 'Content-Range': `bytes ${start}-${size - 1}/${size}`, ETag: etag },
  });
}

test('an interrupted response resumes at the first missing byte and writes one file', async () => {
  const retry = vi.fn();
  const get = vi.spyOn(api, 'readFileBlob')
    .mockResolvedValueOnce(interval('abc', 0, 6))
    .mockResolvedValueOnce(interval('def', 3, 6));
  const result = await readWorkspaceDownload('project', '研究/archive.tar.gz', undefined, retry);
  assert.equal(result.headers.get('X-CloudCLI-File-Size'), '6');
  assert.equal(await result.text(), 'abcdef');
  assert.deepEqual(get.mock.calls[1][2]?.headers, { Range: 'bytes=3-5', 'If-Range': '"first"' });
  assert.deepEqual(retry.mock.calls, [[1], [0]]);
});

test('a large download uses bounded requests and a single ordered output stream', async () => {
  const block = 8 * 1024 * 1024;
  const first = new Uint8Array(block);
  first[block - 1] = 1;
  const get = vi.spyOn(api, 'readFileBlob')
    .mockResolvedValueOnce(new Response(first, {
      status: 206, headers: { 'Content-Range': `bytes 0-${block - 1}/${block + 1}`, ETag: '"first"' },
    }))
    .mockResolvedValueOnce(interval('z', block, block + 1));
  const response = await readWorkspaceDownload('project', 'archive.tar.gz');
  const file = new Uint8Array(await response.arrayBuffer());
  assert.equal(file.length, block + 1);
  assert.deepEqual([...file.slice(-2)], [1, 122]);
  assert.equal(get.mock.calls[0][2]?.headers?.Range, `bytes=0-${block - 1}`);
  assert.equal(get.mock.calls[1][2]?.headers?.Range, `bytes=${block}-${block}`);
});

test.each(['revision', 'offset', 'full'])('rejects a changed or misaligned resume response (%s)', async (kind) => {
  const replacement = kind === 'full' ? new Response('uvwxyz') : interval('xyz', kind === 'offset' ? 2 : 3, 6,
    kind === 'revision' ? '"second"' : '"first"');
  const get = vi.spyOn(api, 'readFileBlob')
    .mockResolvedValueOnce(interval('abc', 0, 6))
    .mockResolvedValueOnce(replacement);
  const response = await readWorkspaceDownload('p', 'file.bin');
  await assert.rejects(response.arrayBuffer(), { status: 412 });
  assert.equal(get.mock.calls.length, 2);
});

test('empty files succeed while missing files, sign-in pages and forbidden requests cannot become saved files', async () => {
  const get = vi.spyOn(api, 'readFileBlob')
    .mockResolvedValueOnce(new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */0' } }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response('<html>Login</html>'))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  assert.equal((await (await readWorkspaceDownload('p', 'empty')).arrayBuffer()).byteLength, 0);
  for (const status of [404, 412, 403]) {
    await assert.rejects(readWorkspaceDownload('p', 'f'), { status });
  }
  assert.equal(get.mock.calls.length, 4);
});

test('a temporary gateway failure can be retried before any bytes arrive', async () => {
  const get = vi.spyOn(api, 'readFileBlob')
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(interval('ok', 0, 2));
  assert.equal(await (await readWorkspaceDownload('p', 'f')).text(), 'ok');
  assert.equal(get.mock.calls.length, 2);
});

test('cancelling a retry never starts another read', async () => {
  const controller = new AbortController();
  const get = vi.spyOn(api, 'readFileBlob').mockRejectedValue(new TypeError('offline'));
  const transfer = readWorkspaceDownload('p', 'file', controller.signal, () => queueMicrotask(() => controller.abort()));
  await assert.rejects(transfer, { name: 'AbortError' });
  assert.equal(get.mock.calls.length, 1);
});
