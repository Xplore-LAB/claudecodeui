import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { buildTerminalAttachmentPrompt } from '@/modules/providers/services/terminal-attachments.service.js';
import { parseFilesInputTag, parseImagesInputTag } from '@/shared/image-attachments.js';
import { normalizeTerminalMessage } from '@/shared/utils.js';

test('terminal prompts carry image and file references that history restores without internal instructions', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-assets-'));
  try {
    const image = { path: path.join(root, 'plot.png'), name: '图.png', mimeType: 'image/png' };
    const pdf = { path: path.join(root, 'paper.pdf'), name: '论文.pdf', mimeType: 'application/pdf' };
    await Promise.all([writeFile(image.path, 'png'), writeFile(pdf.path, 'pdf')]);
    const prompt = await buildTerminalAttachmentPrompt('请读取附件\n解释机制', [image, pdf], root);
    assert.equal(normalizeTerminalMessage(prompt, 'mixed-1'), prompt);
    const images = parseImagesInputTag(prompt);
    const files = parseFilesInputTag(images.text);
    assert.equal(files.text, '请读取附件\n解释机制');
    assert.deepEqual(images.attachments, [{ path: image.path, name: image.name }]);
    assert.deepEqual(files.attachments, [{ path: pdf.path, name: pdf.name }]);
    const onlyFile = await buildTerminalAttachmentPrompt('', [pdf], root);
    assert.ok(normalizeTerminalMessage(onlyFile, 'only-file'));
    assert.equal(parseFilesInputTag(onlyFile).text, '');
    assert.equal(await buildTerminalAttachmentPrompt('普通消息', undefined, root), '普通消息');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('terminal attachment validation accepts large uploads but refuses malformed, missing, out-of-store, nested and linked files', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-assets-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'terminal-outside-'));
  try {
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    await mkdir(path.join(root, 'nested'));
    await writeFile(path.join(root, 'nested', 'deep.txt'), 'deep');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'));
    await writeFile(path.join(root, 'large.bin'), '');
    await truncate(path.join(root, 'large.bin'), 10 * 1024 * 1024 + 1);
    const largeAttachment = { path: path.join(root, 'large.bin'), name: 'large.bin' };
    const prompt = await buildTerminalAttachmentPrompt('hello', [largeAttachment], root);
    assert.deepEqual(parseFilesInputTag(prompt).attachments, [largeAttachment]);
    const invalid: unknown[] = [
      null, 'file.pdf', [{ name: 'no-path' }], Array(11).fill({ path: 'missing' }),
      [{ path: 'missing.pdf' }], [{ path: path.join(outside, 'secret.txt') }],
      [{ path: '../secret.txt' }], [{ path: 'nested/deep.txt' }], [{ path: 'linked.txt' }],
      [{ path: root }],
    ];
    for (const attachments of invalid) {
      await assert.rejects(buildTerminalAttachmentPrompt('hello', attachments, root), { code: 'INVALID_TERMINAL_ATTACHMENTS' });
    }
  } finally {
    await Promise.all([rm(root, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]);
  }
});


test('cached uploads with misdecoded Chinese names can be retried without changing their paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-cached-unicode-'));
  const filePath = path.join(root, 'existing.pdf');
  try {
    await writeFile(filePath, 'regression fixture');
    const filename = '测试论文.pdf';
    const cached = { path: filePath, name: Buffer.from(filename, 'utf8').toString('latin1'), mimeType: 'application/pdf' };
    const prompt = await buildTerminalAttachmentPrompt('读取附件', [cached], root);
    assert.equal(normalizeTerminalMessage(prompt, 'retry-cached-1'), prompt);
    assert.deepEqual(parseFilesInputTag(prompt).attachments, [{ path: filePath, name: filename }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});
