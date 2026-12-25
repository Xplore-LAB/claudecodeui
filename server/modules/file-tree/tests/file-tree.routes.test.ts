import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import test from 'node:test';

import express, { type RequestHandler } from 'express';

import { createBrowserDownloadRouter, createFileTreeRouter } from '@/modules/file-tree/file-tree.routes.js';
import { createBrowserDownloadService } from '@/modules/file-tree/services/browser-download.service.js';
import type { FileTreeServices } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

function createFakeServices(overrides: Partial<FileTreeServices> = {}): FileTreeServices {
  const unexpectedOperation = async (): Promise<never> => {
    throw new Error('Unexpected File Tree service call');
  };

  return {
    browseWorkspace: unexpectedOperation,
    createWorkspaceFolder: unexpectedOperation,
    readTextFile: unexpectedOperation,
    describeDownload: unexpectedOperation,
    openFile: unexpectedOperation,
    saveTextFile: unexpectedOperation,
    listProjectFiles: unexpectedOperation,
    createEntry: unexpectedOperation,
    renameEntry: unexpectedOperation,
    deleteEntry: unexpectedOperation,
    storeUploadedFiles: unexpectedOperation,
    ...overrides,
  };
}

const passUploadRequest: RequestHandler = (_request, _response, next) => next();

test('browser handoff requires a signed-in owner, scopes cookies by transfer and streams resumable attachments', async () => {
  let active = true;
  let timestamp = 0;
  let etag = '"v1"';
  const filename = '数据 100%.tar.gz';
  const path = 'project/' + filename;
  const services = createFakeServices({
    describeDownload: async (project, file) => {
      assert.deepEqual([project, file], ['p', path]);
      return { size: 6, etag };
    },
    openFile: async (project, file, bytes, version) => {
      assert.deepEqual([project, file], ['p', path]);
      if (bytes) assert.deepEqual([bytes, version], ['bytes=3-', '"v1"']);
      return { size: 6, etag, contentType: 'application/gzip', stream: Readable.from([bytes ? 'def' : 'abcdef']),
        range: bytes ? { start: 3, end: 5 } : undefined };
    },
  });
  const app = express();
  app.use(express.json());
  const downloads = createBrowserDownloadService(services, id => active && id === 1, () => timestamp);
  app.use('/api/file-tree/downloads', createBrowserDownloadRouter(downloads, (req, res, next) => {
    if (req.get('authorization') !== 'Bearer example') { res.sendStatus(401); return; }
    Object.assign(req, { user: { id: 1 } });
    next();
  }, { error: () => undefined }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/file-tree/downloads/`;
    const url = base + 'a'.repeat(32);
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer example' },
      body: JSON.stringify({ projectId: 'p', path }) };
    assert.equal((await fetch(url + '/prepare', { method: 'POST' })).status, 401);
    assert.equal((await fetch(url + '/prepare?token=ignored', init)).status, 401);
    assert.equal((await fetch(base + 'bad/prepare', init)).status, 400);
    const prepare = await fetch(url + '/prepare', init);
    assert.deepEqual(await prepare.json(), { size: 6 });
    const cookieHeader = prepare.headers.get('set-cookie')!;
    assert.match(cookieHeader, /HttpOnly; SameSite=Strict; Max-Age=3600/i);
    assert.doesNotMatch(cookieHeader, /Path=|Domain=|Bearer|example/i);
    const headers = { cookie: cookieHeader.split(';')[0] };
    assert.equal((await fetch(url + '/file')).status, 401);
    assert.equal((await fetch(base + 'b'.repeat(32) + '/file', { headers })).status, 401);
    const head = await fetch(url + '/file', { method: 'HEAD', headers });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('Content-Length'), '6');
    assert.equal(head.headers.get('ETag'), etag);
    assert.equal(head.headers.get('Content-Type'), 'application/octet-stream');
    assert.match(head.headers.get('Content-Disposition')!, /^attachment;.*filename\*=UTF-8''/);
    assert.ok(head.headers.get('Content-Disposition')!.includes(encodeURIComponent(filename)));
    const full = await fetch(url + '/file?path=other', { headers });
    assert.equal(await full.text(), 'abcdef');
    timestamp += 180_000;
    const part = await fetch(url + '/file', { headers: { ...headers, Range: 'bytes=3-', 'If-Range': etag } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('Content-Range'), 'bytes 3-5/6');
    assert.equal(await part.text(), 'def');
    active = false;
    assert.equal((await fetch(url + '/file', { headers })).status, 401);
    active = true;
    etag = '"v2"';
    assert.equal((await fetch(url + '/file', { headers })).status, 412);
    assert.equal((await fetch(url + '/file', { headers })).status, 401);
    const secure = await fetch(url + '/prepare', { ...init, headers: { ...init.headers, Origin: 'https://example.org' } });
    assert.match(secure.headers.get('set-cookie')!, /; Secure$/);
  } finally {
    server.close();
  }
});

test('an unused download expires after two minutes, and started downloads have a bounded resume window', async () => {
  let now = 0;
  const files = createFakeServices({
    describeDownload: async () => ({ size: 0, etag: '"a"' }),
    openFile: async () => ({ size: 0, etag: '"a"', contentType: 'text/plain', stream: Readable.from([]) }),
  });
  const downloads = createBrowserDownloadService(files, () => true, () => now);
  const waiting = await downloads.prepare('one', 1, 'p', 'sample');
  const started = await downloads.prepare('two', 1, 'p', 'sample');
  (await downloads.open('one', waiting.key, true)).file.stream.destroy();
  (await downloads.open('two', started.key, false)).file.stream.destroy();
  now = 120_000;
  await assert.rejects(downloads.open('one', waiting.key, false), { statusCode: 401 });
  now = 3_600_000;
  await assert.rejects(downloads.open('two', started.key, false), { statusCode: 401 });
});

async function withFileTreeServer(
  services: FileTreeServices,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use('/api/file-tree', createFileTreeRouter(
    services,
    passUploadRequest,
    { maximumFileSizeMegabytes: 200, maximumFileCount: 20 },
    { error: () => undefined },
  ));

  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('project files route uses the File Tree API namespace and forwards the project id', async () => {
  const inputs: Parameters<FileTreeServices['listProjectFiles']>[] = [];
  const services = createFakeServices({
    listProjectFiles: async (...input) => {
      inputs.push(input);
      return [];
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  });

  assert.deepEqual(inputs, [['project-1', { respectGitignore: false }]]);
});

test('project files route requests gitignore filtering when explicitly enabled', async () => {
  const inputs: Parameters<FileTreeServices['listProjectFiles']>[] = [];
  const services = createFakeServices({
    listProjectFiles: async (...input) => {
      inputs.push(input);
      return [];
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/file-tree/projects/project-1/files?respectGitignore=true`,
    );

    assert.equal(response.status, 200);
  });

  assert.deepEqual(inputs, [['project-1', { respectGitignore: true }]]);
});

test('project files route forwards a linked directory with gitignore filtering', async () => {
  const revealDirectory = '/workspace/实验资料/';
  const services = createFakeServices({
    listProjectFiles: async (projectId, options) => {
      assert.equal(projectId, 'project-1');
      assert.deepEqual(options, { respectGitignore: true, revealDirectory });
      return [];
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const query = new URLSearchParams({ respectGitignore: 'true', revealDirectory });
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files?${query}`);
    assert.equal(response.status, 200);
  });
});

test('raw file downloads report the file size while streaming the original bytes', async () => {
  const bytes = Buffer.from([0x50, 0x4b, 0xff]);
  const services = createFakeServices({
    openFile: async () => ({ contentType: 'application/octet-stream', size: bytes.length, stream: Readable.from([bytes]) }),
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/content?path=example.bin`);

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-CloudCLI-File-Size'), '3');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  });
});

test('archive downloads advertise a validator, forward If-Range, and identify an invalid offset', async () => {
  const services = createFakeServices({
    openFile: async (_, path, range, version) => {
      assert.equal(path, '档案.tar.gz');
      if (range === 'bytes=12-') {
        throw new AppError('Range', { code: 'FILE_RANGE_UNSATISFIABLE', statusCode: 416, details: 12 });
      }
      assert.equal(range, 'bytes=5-8');
      assert.equal(version, '"rev1"');
      return { contentType: 'application/gzip', size: 12, etag: version, range: { start: 5, end: 8 },
        stream: Readable.from([Buffer.from('5678')]) };
    },
  });
  await withFileTreeServer(services, async (base) => {
    const url = base + '/api/file-tree/projects/p/files/content?path=' + encodeURIComponent('档案.tar.gz');
    const part = await fetch(url, { headers: { Range: 'bytes=5-8', 'If-Range': '"rev1"' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('etag'), '"rev1"');
    assert.equal(part.headers.get('content-range'), 'bytes 5-8/12');
    assert.equal(part.headers.get('content-length'), '4');
    assert.equal(part.headers.get('x-cloudcli-file-size'), '12');
    assert.equal(await part.text(), '5678');
    const invalid = await fetch(url, { headers: { Range: 'bytes=12-' } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), 'bytes */12');
  });
});

test('PDF citations advertise byte ranges and return only the requested bytes', async () => {
  const services = createFakeServices({
    openFile: async (_projectId, _path, header) => {
      const bytes = Buffer.from('%PDF-example');
      const range = header ? { start: 0, end: 4 } : undefined;
      if (header) assert.equal(header, 'bytes=0-4');
      return { contentType: 'application/pdf', size: bytes.length, range,
        stream: Readable.from([range ? bytes.subarray(0, 5) : bytes]) };
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const url = `${baseUrl}/api/file-tree/projects/project-1/files/content?path=article.pdf`;
    const head = await fetch(url, { method: 'HEAD' });
    assert.equal(head.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(head.headers.get('Content-Length'), '12');
    const partial = await fetch(url, { headers: { Range: 'bytes=0-4' } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('Content-Range'), 'bytes 0-4/12');
    assert.equal(partial.headers.get('Content-Length'), '5');
    assert.equal(await partial.text(), '%PDF-');
  });
});

test('create route parses the transport payload before invoking the service', async () => {
  const inputs: Parameters<FileTreeServices['createEntry']>[0][] = [];
  const services = createFakeServices({
    createEntry: async (input) => {
      inputs.push(input);
      return {
        success: true,
        path: '/workspace/project/src/example.ts',
        name: input.name,
        type: input.type,
        message: 'File created successfully',
      };
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        path: '/workspace/project/src',
        type: 'file',
        name: 'example.ts',
      }),
    });

    assert.equal(response.status, 200);
  });

  assert.deepEqual(inputs, [{
    projectId: 'project-1',
    parentPath: '/workspace/project/src',
    type: 'file',
    name: 'example.ts',
  }]);
});

test('create route rejects invalid entry types without calling the service', async () => {
  let createCalled = false;
  const services = createFakeServices({
    createEntry: async () => {
      createCalled = true;
      throw new Error('createEntry should not run for invalid input');
    },
  });

  await withFileTreeServer(services, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/file-tree/projects/project-1/files/create`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'link', name: 'example' }),
    });
    const payload = await response.json() as { error: string };

    assert.equal(response.status, 400);
    assert.equal(payload.error, 'Type must be "file" or "directory"');
  });

  assert.equal(createCalled, false);
});
