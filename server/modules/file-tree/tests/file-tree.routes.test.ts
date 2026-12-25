import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import test from 'node:test';

import express, { type RequestHandler } from 'express';

import { createFileTreeRouter } from '@/modules/file-tree/file-tree.routes.js';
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
