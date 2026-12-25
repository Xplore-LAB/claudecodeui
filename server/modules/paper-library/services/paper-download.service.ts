import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { AppError, readObjectRecord } from '@/shared/utils.js';

const run = promisify(execFile);
let downloading = false;

/** Used by the paper library route to obtain one verified OA PDF through the installed CiteCargo CLI. */
export async function downloadPaper(reference: string, signal: AbortSignal): Promise<{ pdf: Buffer; filename: string }> {
  if (downloading) throw new AppError('A paper download is already running.', { statusCode: 429, code: 'PAPER_DOWNLOAD_BUSY' });
  downloading = true;
  let folder: string | undefined;
  try {
    folder = await mkdtemp(path.join(tmpdir(), 'cloudcli-paper-'));
    const command = process.env.CLOUDCLI_PAPER_TOOL || path.join(homedir(), '.local/bin/paper-tool');
    await run(command, ['fetch', '--out', folder, '--oa-only', '--', reference], {
      timeout: 90_000, maxBuffer: 256 * 1024, windowsHide: true, signal,
    });
    const report = readObjectRecord(JSON.parse(await readFile(path.join(folder, 'report.json'), 'utf8')));
    const entry = Array.isArray(report?.results) && report.results.length === 1 ? readObjectRecord(report.results[0]) : null;
    if (entry?.status !== 'PDF_SAVED' || typeof entry.pdf !== 'string') throw new Error('No verified PDF');
    const resolved = await realpath(path.resolve(folder, entry.pdf));
    const relative = path.relative(await realpath(folder), resolved);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('PDF outside output folder');
    const file = await stat(resolved);
    if (!file.isFile() || file.size > 50 * 1024 * 1024) throw new Error('Invalid PDF size');
    const pdf = await readFile(resolved);
    if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new Error('Invalid PDF');
    return { pdf, filename: path.basename(resolved) };
  } catch (cause) {
    const code = readObjectRecord(cause)?.code;
    if (code === 'ENOENT' && readObjectRecord(cause)?.syscall === 'spawn ' + (process.env.CLOUDCLI_PAPER_TOOL || path.join(homedir(), '.local/bin/paper-tool'))) {
      throw new AppError('CiteCargo is unavailable on this server.', { statusCode: 503, code: 'PAPER_TOOL_UNAVAILABLE' });
    }
    throw new AppError('CiteCargo did not return a verified open-access PDF.', { statusCode: 422, code: 'PAPER_DOWNLOAD_FAILED' });
  } finally {
    try {
      if (folder) await rm(folder, { recursive: true, force: true });
    } finally {
      downloading = false;
    }
  }
}
