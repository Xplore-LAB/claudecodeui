import assert from 'node:assert/strict';
import { rm, stat } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';

import router from '@/modules/assets/assets.routes.js';
import { appendFilesInputTag } from '@/shared/image-attachments.js';
import { normalizeTerminalMessage } from '@/shared/utils.js';

test('chat uploads accept files larger than 10 MB and retain the ten-file limit', async () => {
  const app = express();
  app.use('/assets', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.on('listening', resolve));
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}/assets/files`;
  let uploadedPath: string | undefined;
  try {
    const size = 10 * 1024 * 1024 + 1;
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(size)]), 'large.bin');
    const response = await fetch(endpoint, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    const body = await response.json() as { attachments: Array<{ path: string }> };
    uploadedPath = body.attachments[0].path;
    assert.equal((await stat(uploadedPath)).size, size);

    const tooManyFiles = new FormData();
    for (let index = 0; index < 11; index += 1) {
      tooManyFiles.append('files', new Blob(['fixture']), `file-${index}.txt`);
    }
    const rejected = await fetch(endpoint, { method: 'POST', body: tooManyFiles });
    assert.equal(rejected.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (uploadedPath) await rm(uploadedPath);
  }
});

test('browser multipart Chinese filenames remain readable and form a valid terminal prompt', async () => {
  const app = express();
  app.use('/assets', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.on('listening', resolve));
  let uploadedPath: string | undefined;
  try {
    const form = new FormData();
    form.append('files', new Blob(['unicode upload regression fixture']), '测试论文.pdf');
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/assets/files`, { method: 'POST', body: form });
    assert.equal(response.status, 200);
    const body = await response.json() as { attachments: Array<{ name: string; path: string }> };
    uploadedPath = body.attachments[0].path;
    const prompt = appendFilesInputTag('读取附件', body.attachments);
    assert.equal(normalizeTerminalMessage(prompt, 'unicode-upload-1'), prompt);
    assert.equal(body.attachments[0].name, '测试论文.pdf');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (uploadedPath) await rm(uploadedPath);
  }
});
