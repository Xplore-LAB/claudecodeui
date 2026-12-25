import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import JSZip from 'jszip';

import { AppError } from '@/shared/utils.js';

const run = promisify(execFile);
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
let parsing = false;

/** Used by the paper library route to parse a PDF locally with MinerU and return its Markdown and raster figures. */
export async function reflowPaper(pdf: Buffer, signal: AbortSignal) {
  if (parsing) throw new AppError('MinerU is processing another PDF.', { statusCode: 429, code: 'PAPER_REFLOW_BUSY' });
  const command = process.env.CLOUDCLI_MINERU_TOOL || path.join(homedir(), 'apps/ai-services/mineru-env/bin/mineru-kit');
  let directory: string | undefined;
  parsing = true;
  try {
    directory = await mkdtemp(path.join(tmpdir(), 'cloudcli-reflow-'));
    const input = path.join(directory, 'paper.pdf');
    const output = path.join(directory, 'result.zip');
    await writeFile(input, pdf);
    await run(command, ['parse', input, '-o', output, '--format', 'zip', '--tier', 'flash', '--ocr-mode', 'txt'], {
      env: { ...process.env, MINERU_TELEMETRY_DISABLED: '1', MINERU_API_URL: '', MINERU_API_KEY: '' },
      timeout: 100_000, maxBuffer: 1024 * 1024, signal,
    });
    if ((await stat(output)).size > MAX_OUTPUT_BYTES) throw new Error('MinerU output exceeds the reader limit');
    const archive = await JSZip.loadAsync(await readFile(output));
    const entries = Object.values(archive.files).filter((entry) => !entry.dir);
    const markdownFile = entries.find((entry) => /(?:^|\/)markdown\.md$/i.test(entry.name))
      ?? entries.find((entry) => /\.md$/i.test(entry.name));
    if (!markdownFile) throw new Error('Missing MinerU Markdown');
    const markdown = await markdownFile.async('string');
    if (!markdown.trim() || Buffer.byteLength(markdown) > 2 * 1024 * 1024) throw new Error('Invalid MinerU Markdown');

    const images: Record<string, string> = Object.create(null);
    let imageBytes = 0;
    for (const entry of entries) {
      const source = path.posix.relative(path.posix.dirname(markdownFile.name), entry.name);
      if (!/^images\/[\w./-]+\.(?:png|jpe?g|webp)$/i.test(source)) continue;
      const bytes = await entry.async('nodebuffer');
      imageBytes += bytes.length;
      if (imageBytes > MAX_OUTPUT_BYTES) throw new Error('MinerU figures exceed the reader limit');
      const extension = path.extname(source).slice(1).toLowerCase();
      const mime = extension === 'jpg' ? 'jpeg' : extension;
      images[source] = `data:image/${mime};base64,${bytes.toString('base64')}`;
    }
    return { markdown, images };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && (error as NodeJS.ErrnoException).path === command) {
      throw new AppError('MinerU is unavailable on this server.', { statusCode: 503, code: 'MINERU_UNAVAILABLE' });
    }
    throw new AppError('MinerU could not reflow this PDF.', { statusCode: 422, code: 'PAPER_REFLOW_FAILED' });
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true });
    } finally {
      parsing = false;
    }
  }
}
