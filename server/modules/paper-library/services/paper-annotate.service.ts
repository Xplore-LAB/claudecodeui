import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { AppError } from '@/shared/utils.js';

const run = promisify(execFile);
type Annotation = { page: number; region: [number, number, number, number]; comment: string; author: string };

const WRITE_ANNOTATIONS = String.raw`
import json, sys, fitz

source, metadata, output = sys.argv[1:]
with open(metadata, encoding="utf-8") as stream:
    notes = json.load(stream)
with fitz.open(source) as pdf:
    for note in notes:
        if note["page"] > len(pdf):
            raise ValueError("Page outside PDF")
        page = pdf[note["page"] - 1]
        x, y, w, h = note["region"]
        bounds = page.rect
        region = fitz.Rect(
            bounds.x0 + x * bounds.width,
            bounds.y0 + y * bounds.height,
            bounds.x0 + (x + w) * bounds.width,
            bounds.y0 + (y + h) * bounds.height,
        ) * page.derotation_matrix
        annotation = page.add_highlight_annot(region)
        annotation.set_info(title=note["author"], content=note["comment"])
        annotation.update()
    pdf.save(output, deflate=True)
`;

function parseNotes(value: string): Annotation[] {
  try {
    const entries: unknown = JSON.parse(value);
    if (Array.isArray(entries) && entries.length > 0 && entries.length <= 100) {
      return entries.map((entry): Annotation => {
        const { page, region, comment, author } = entry ?? {};
        if (!Number.isSafeInteger(page) || page < 1 || !Array.isArray(region) || region.length !== 4
          || !region.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate))
          || region[0] < 0 || region[1] < 0 || region[2] <= 0 || region[3] <= 0
          || region[0] + region[2] > 1.000001 || region[1] + region[3] > 1.000001
          || typeof comment !== 'string' || !comment.trim() || comment.length > 8500
          || typeof author !== 'string' || !author.trim() || author.length > 80) {
          throw new Error('Invalid note');
        }
        return { page, region: region as Annotation['region'], comment, author };
      });
    }
  } catch {
    // The HTTP layer receives a single client error for invalid notes.
  }
  throw new AppError('Provide one to 100 valid PDF annotations.', { statusCode: 400, code: 'INVALID_PAPER_NOTES' });
}

/** Used by the paper-library route to make a separate PDF with the selected note highlights. */
export async function annotatePaper(pdf: Buffer, metadata: string, signal: AbortSignal): Promise<Buffer> {
  if (pdf.subarray(0, 5).toString() !== '%PDF-') {
    throw new AppError('Provide a valid PDF file.', { statusCode: 400, code: 'INVALID_PAPER_PDF' });
  }
  const notes = parseNotes(metadata);
  const folder = await mkdtemp(path.join(tmpdir(), 'cloudcli-annotated-'));
  try {
    const input = path.join(folder, 'source.pdf');
    const data = path.join(folder, 'notes.json');
    const output = path.join(folder, 'annotated.pdf');
    await Promise.all([writeFile(input, pdf), writeFile(data, JSON.stringify(notes))]);
    await run(process.env.CLOUDCLI_PDF_PYTHON || '/usr/bin/python3',
      ['-c', WRITE_ANNOTATIONS, input, data, output], { timeout: 30_000, maxBuffer: 128 * 1024, signal });
    return await readFile(output);
  } catch {
    throw new AppError('Could not export this PDF with its notes.', { statusCode: 422, code: 'PAPER_ANNOTATION_EXPORT_FAILED' });
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
}
