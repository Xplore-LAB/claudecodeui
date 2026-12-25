import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import { AppError } from '@/shared/utils.js';

const run = promisify(execFile);
const MAX_BYTES = 64 * 1024 * 1024;
const PRESENTATION_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
let converting = 0;

/** Converts a file already authorized by the file-tree route into a slide PDF. */
export async function renderPresentationPreview(
  file: { contentType: string; size: number; stream: Readable },
  signal: AbortSignal,
): Promise<Buffer> {
  if (file.contentType !== PRESENTATION_MIME || file.size > MAX_BYTES) {
    file.stream.destroy();
    throw new AppError('PPTX preview supports files up to 64 MiB.', { statusCode: 422, code: 'PPTX_UNSUPPORTED' });
  }
  if (converting >= 2) {
    file.stream.destroy();
    throw new AppError('Presentation preview is busy. Try again shortly.', { statusCode: 503, code: 'PPTX_BUSY' });
  }
  converting++;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'cloudcli-pptx-'));
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) callback(new Error('Presentation exceeded size limit'));
        else callback(null, chunk);
      },
    });
    await pipeline(file.stream, limit, createWriteStream(join(directory, 'slides.pptx'), { mode: 0o600 }), { signal });
    // A fresh profile and private filesystem/network keep imported documents
    // from reaching the workspace, configuration, or external resources.
    await run('/usr/bin/bwrap', [
      '--unshare-all', '--die-with-parent', '--clearenv',
      '--ro-bind', '/usr', '/usr', '--symlink', 'usr/lib', '/lib',
      '--symlink', 'usr/lib64', '/lib64', '--symlink', 'usr/bin', '/bin',
      '--ro-bind', '/etc/libreoffice', '/etc/libreoffice',
      '--ro-bind', '/etc/ld.so.cache', '/etc/ld.so.cache',
      '--ro-bind', '/etc/fonts', '/etc/fonts', '--proc', '/proc', '--dev', '/dev',
      '--tmpfs', '/tmp', '--bind', directory, '/work', '--chdir', '/work',
      '--setenv', 'HOME', '/work', '--setenv', 'PATH', '/usr/bin', '--setenv', 'LANG', 'C.UTF-8',
      '/usr/bin/prlimit', '--fsize=' + MAX_BYTES, '--',
      '/usr/bin/soffice', '-env:UserInstallation=file:///work/profile', '--headless',
      '--infilter=Impress MS PowerPoint 2007 XML', '--convert-to', 'pdf:impress_pdf_Export',
      '--outdir', '/work', '/work/slides.pptx',
    ], { signal, timeout: 45000, maxBuffer: 96 * 1024 });
    const output = join(directory, 'slides.pdf');
    if ((await stat(output)).size > MAX_BYTES) throw new Error('Converted slides exceeded size limit');
    return await readFile(output, { signal });
  } catch {
    throw new AppError('Could not generate slides. Download the original PPTX to open it.', {
      statusCode: 422, code: 'PPTX_PREVIEW_FAILED',
    });
  } finally {
    converting--;
    file.stream.destroy();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
