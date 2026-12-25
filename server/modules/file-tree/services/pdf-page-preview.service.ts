import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import { AppError } from '@/shared/utils.js';

const MAX_PDF_SIZE = 80 * 1024 * 1024;
const run = promisify(execFile);
let rendering = 0;
const renderPage = String.raw`
import base64, fitz, hashlib, json, re, sys

def decode_trailer_id(value):
    if value.startswith("<"):
        digits = re.sub(r"\s+", "", value[1:-1])
        return digits.lower() + ("0" if len(digits) % 2 else "")
    escapes = {"n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "\r\n": "", "\r": "", "\n": ""}
    def unescape(match):
        text = match[0][1:]
        if text[0] in "01234567":
            return chr(int(text, 8) % 256)
        return escapes.get(text, text)
    try:
        return re.sub(r"\\(?:[0-7]{1,3}|\r\n|[\s\S])", unescape, value[1:-1]).encode("latin-1").hex()
    except UnicodeEncodeError:
        return ""

filename, requested, quote, region = sys.argv[1:]
with fitz.open(filename, filetype="pdf") as document:
    count = len(document)
    if not count or document.needs_pass:
        raise ValueError("Unreadable PDF")
    number = min(int(requested), count)
    page = document[number - 1]
    bounds = page.rect
    scale = min(1.8, 1440 / max(bounds.width, bounds.height))
    image = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csRGB, alpha=False)
    comments = []
    for annotation in page.annots():
        content = (annotation.info.get("content") or "").strip()[:4000]
        if content and content not in comments:
            comments.append(content)
        if len(comments) >= 50:
            break
    areas = []
    source = ""
    terms = quote.split()
    if terms and number == int(requested):
        normalized = " ".join(terms)
        pattern = (r"(?<!\w)" if normalized[0].isalnum() else "") + re.escape(normalized) + (r"(?!\w)" if normalized[-1].isalnum() else "")
        text = " ".join(page.get_text(sort=True).split())
        if len(re.findall(pattern, text)) == 1:
            for match in page.search_for(normalized)[:32]:
                box = (match * page.rotation_matrix) & bounds
                if not box.is_empty:
                    areas.append([(box.x0 - bounds.x0) / bounds.width, (box.y0 - bounds.y0) / bounds.height,
                                  box.width / bounds.width, box.height / bounds.height])
            if areas:
                source = normalized
                # Retain the sentence around a short citation, when it belongs to one text block.
                blocks = [" ".join(block[4].split()) for block in page.get_text("blocks") if block[6] == 0]
                containing = [(block, match) for block in blocks for match in re.finditer(pattern, block)]
                if len(containing) == 1:
                    block, match = containing[0]
                    breaks = list(re.finditer(r"[.!?](?=\s+[A-Z]|$)|[。！？]", block))
                    start = max((mark.end() for mark in breaks if mark.end() <= match.start()), default=0)
                    end = next((mark.end() for mark in breaks if mark.end() >= match.end()), len(block))
                    sentence = block[start:end].strip()
                    if len(sentence) <= 1000:
                        source = sentence
    if region and not source and number == int(requested):
        left, top, width, height = map(float, region.split(","))
        box = fitz.Rect(bounds.x0 + left * bounds.width, bounds.y0 + top * bounds.height,
                        bounds.x0 + (left + width) * bounds.width, bounds.y0 + (top + height) * bounds.height) & bounds
        if not box.is_empty:
            selected = " ".join(page.get_textbox(box * page.derotation_matrix).split())
            # A large box may enclose multiple paragraphs. Return a bounded excerpt.
            source = (selected if len(selected) <= 1000 else selected[:1001].rsplit(" ", 1)[0][:1000]) or source
    # Match PDF.js fingerprints so notes follow the PDF into either reader.
    id_type, trailer_id = document.xref_get_key(-1, "ID")
    id_values = re.findall(r"<[0-9a-fA-F\s]*>|\((?:\\[\s\S]|[^\\()])*\)", trailer_id) if id_type == "array" else []
    ids = [decode_trailer_id(value) for value in id_values]
    def valid_id(value):
        return len(value) == 32 and value != "0" * 32
    if ids and valid_id(ids[0]):
        original = ids[0]
        modified = ids[1] if len(ids) > 1 and ids[1] != original and valid_id(ids[1]) else None
    else:
        with open(filename, "rb") as raw:
            original = hashlib.md5(raw.read(1024).ljust(1024, b"\0")).hexdigest()
        modified = None
    print(json.dumps({"page": number, "total": count, "width": image.width, "height": image.height,
                      "image": base64.b64encode(image.tobytes("png")).decode("ascii"), "comments": comments,
                      "areas": areas, "excerpt": source, "fingerprints": [original, modified]}))
`;

/** Renders one authorized workspace PDF page outside the mobile WebView. */
export async function previewWorkspacePdfPage(file: { contentType: string; size: number; stream: Readable },
  { page, quote, region }: { page: number; quote: string; region: string }, signal: AbortSignal): Promise<unknown> {
  if (file.contentType !== 'application/pdf' || file.size > MAX_PDF_SIZE) {
    file.stream.destroy();
    throw new AppError('Unsupported PDF preview.', { statusCode: 422, code: 'PDF_PREVIEW_UNSUPPORTED' });
  }
  if (rendering >= 3) {
    file.stream.destroy();
    throw new AppError('PDF preview is busy.', { statusCode: 503, code: 'PDF_PREVIEW_BUSY' });
  }

  rendering++;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), 'cloudcli-pdf-page-'));
    const input = join(directory, 'source.pdf');
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > MAX_PDF_SIZE) callback(new Error('PDF exceeded preview size'));
        else callback(null, chunk);
      },
    });
    await pipeline(file.stream, limit, createWriteStream(input, { mode: 0o600 }), { signal });
    const { stdout } = await run(process.env.CLOUDCLI_PDF_PYTHON || '/usr/bin/python3',
      ['-c', renderPage, input, String(page), quote, region], { signal, timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch {
    throw new AppError('Could not display this PDF page.', { statusCode: 422, code: 'PDF_PREVIEW_FAILED' });
  } finally {
    rendering--;
    file.stream.destroy();
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}
