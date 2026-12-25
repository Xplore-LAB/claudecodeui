import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import { appConfigDb } from '@/modules/database/index.js';
import { openWorkspaceFile } from '@/modules/file-tree/index.js';
import { AppError } from '@/shared/utils.js';

type Connection = { userId: number; name: string; apiKey: string };
type CloudItem = { key: string; version: number; data: Record<string, unknown> };
type Note = { id: string; page: number; category: string; quote: string; comment: string; region?: number[] };
type SyncInput = {
  reference: string;
  tags: string[];
  notes: Note[];
  workspace?: { projectId: string; path: string; edition: string };
};
const ZOTERO = 'https://api.zotero.org';
const MAX_PDF = 80 * 1024 * 1024;
const KEY = /^[23456789A-NP-Z]{8}$/;
const CATEGORIES = new Set(['question', 'method', 'result', 'limitation', 'idea']);
let pdfReads = 0;

const failure = (statusCode: number, code: string, message: string) => new AppError(message, { statusCode, code });

function settingKey(user: number): string {
  return 'zotero.cloud.' + user;
}

function encryptionKey(): Buffer {
  return createHash('sha256').update('cloudcli/zotero-cloud/v1\0')
    .update(process.env.JWT_SECRET || appConfigDb.getOrCreateJwtSecret()).digest();
}

function loadConnection(user: number): Connection | undefined {
  const payload = appConfigDb.get(settingKey(user));
  if (!payload) return;
  try {
    const [iv, authTag, encrypted] = payload.split('.').map((part) => Buffer.from(part, 'base64url'));
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
    decipher.setAAD(Buffer.from(settingKey(user)));
    decipher.setAuthTag(authTag);
    return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')) as Connection;
  } catch {
    throw failure(409, 'ZOTERO_RECONNECT', 'Reconnect the Zotero cloud account.');
  }
}

async function request(apiKey: string, path: string, signal: AbortSignal, options: RequestInit = {}): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set('Zotero-API-Key', apiKey);
  headers.set('Zotero-API-Version', '3');
  if (options.body) headers.set('Content-Type', 'application/json');
  let result: Response;
  try {
    result = await fetch(ZOTERO + path, { ...options, headers, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) });
  } catch {
    throw failure(502, 'ZOTERO_UNREACHABLE', 'Could not reach Zotero cloud.');
  }
  if (result.ok) return result;

  await result.body?.cancel();
  if (result.status === 401 || result.status === 403) throw failure(403, 'ZOTERO_PERMISSION', 'Zotero denied access.');
  if (result.status === 404) throw failure(404, 'ZOTERO_ITEM_MISSING', 'The Zotero item could not be found.');
  if (result.status === 412 || result.status === 409) throw failure(409, 'ZOTERO_CONFLICT', 'The Zotero item changed.');
  if (result.status === 429) throw failure(429, 'ZOTERO_BUSY', 'Zotero is rate-limiting requests.');
  throw failure(502, 'ZOTERO_WRITE_FAILED', 'Zotero could not complete the request.');
}

/** Exposes the current user's connection state without returning its credential. */
export function zoteroCloudStatus(user: number) {
  const account = loadConnection(user);
  return account ? { connected: true, name: account.name } : { connected: false };
}

/** Verifies a personal-library cloud key and saves it for the current CloudCLI user. */
export async function connectZoteroCloud(user: number, apiKey: string, signal: AbortSignal) {
  const response = await request(apiKey, '/keys/current', signal);
  const data = await response.json() as { userID?: number; username?: string; access?: { user?: Record<string, unknown> } };
  const access = data.access?.user;
  if (!Number.isSafeInteger(data.userID) || !data.userID || !access?.library || !access.notes || !access.write) {
    throw failure(403, 'ZOTERO_PERMISSION', 'Enable library access, notes access, and write access for the key.');
  }
  const account = { userId: data.userID, name: data.username ?? '', apiKey };
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(settingKey(user)));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(account)), cipher.final()]);
  appConfigDb.set(settingKey(user), [iv, cipher.getAuthTag(), encrypted].map((value) => value.toString('base64url')).join('.'));
  return { connected: true, name: account.name };
}

/** Removes the locally stored cloud connection for this CloudCLI user. */
export function disconnectZoteroCloud(user: number) {
  appConfigDb.set(settingKey(user), '');
  return { connected: false };
}

function parseReference(raw: string): { doi?: string; key?: string } {
  const reference = raw.trim();
  const doi = reference.replace(/^doi:\s*/i, '').replace(/^https:\/\/(?:dx\.)?doi\.org\//i, '');
  if (/^10\.\d{4,9}\/[^\s]+$/i.test(doi)) return { doi: doi.toLowerCase() };
  const key = reference.toUpperCase();
  if (KEY.test(key)) return { key };
  const link = reference.match(/^https:\/\/(?:www\.|api\.)?zotero\.org\/(?:[^\s?#]*\/)?items\/([23456789A-NP-Z]{8})(?:[/?#].*)?$/i)
    ?? reference.match(/^zotero:\/\/select\/library\/items\/([23456789A-NP-Z]{8})\/?$/i);
  return link ? { key: link[1].toUpperCase() } : {};
}

/** Bounds and validates the paper-library's sync request before contacting Zotero. */
export function parseZoteroSync(input: unknown): SyncInput {
  const invalid = () => failure(400, 'ZOTERO_BAD_INPUT', 'Provide a DOI or Zotero item key and valid tags or notes.');
  if (!input || typeof input !== 'object') throw invalid();
  const { reference, tags, notes, workspace } = input as Record<string, unknown>;
  if (typeof reference !== 'string' || reference.length > 512 || !Object.keys(parseReference(reference)).length
    || !Array.isArray(tags) || tags.length > 25 || !Array.isArray(notes) || notes.length > 25
    || !tags.every((tag) => typeof tag === 'string' && tag.trim().length > 0 && tag.length <= 100)
    || (!tags.length && !notes.length)) throw invalid();

  const parsed = notes.map((entry): Note => {
    if (!entry || typeof entry !== 'object') throw invalid();
    const { id, page, category, quote = '', comment, region } = entry;
    if (typeof id !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)
      || !Number.isSafeInteger(page) || page < 1 || page > 999999999
      || !CATEGORIES.has(category) || typeof quote !== 'string' || quote.length > 4000
      || typeof comment !== 'string' || !comment.trim() || comment.length > 4000
      || (region !== undefined && (typeof region !== 'string' || region.length > 120))) throw invalid();
    const rect = typeof region === 'string' ? region.split(',').map(Number) : undefined;
    if (rect && (rect.length !== 4 || !rect.every(Number.isFinite) || rect[0] < 0 || rect[1] < 0 || rect[2] <= 0
      || rect[3] <= 0 || rect[0] + rect[2] > 1.000001 || rect[1] + rect[3] > 1.000001)) throw invalid();
    return { id, page, category, quote, comment, region: rect };
  });
  if (new Set(parsed.map((note) => note.id)).size !== parsed.length) throw invalid();
  let source: SyncInput['workspace'];
  if (workspace !== undefined) {
    const value = workspace as Partial<NonNullable<SyncInput['workspace']>> | null;
    if (!value || typeof value.projectId !== 'string' || !value.projectId || value.projectId.length > 512
      || typeof value.path !== 'string' || !value.path || value.path.length > 4096
      || typeof value.edition !== 'string' || !/^\["[a-f0-9]{32}",(?:null|"[a-f0-9]{32}")\]$/.test(value.edition)) throw invalid();
    source = { projectId: value.projectId, path: value.path, edition: value.edition };
  }
  return { reference: reference.trim(), tags: [...new Set(tags.map((tag: string) => tag.trim()))], notes: parsed, workspace: source };
}

async function findPaper(account: Connection, path: string, reference: string, signal: AbortSignal): Promise<CloudItem> {
  const { key, doi } = parseReference(reference);
  const lookup = key ? await (await request(account.apiKey, path + '/items/' + key, signal)).json() as CloudItem
    : undefined;
  const papers = lookup ? [lookup] : await (await request(account.apiKey, path + '/items/top?' + new URLSearchParams({
    q: doi!, qmode: 'everything', limit: '100',
  }), signal)).json() as CloudItem[];
  const matches = papers.filter(({ data }) => data && !data.deleted && !data.parentItem &&
    !['annotation', 'attachment', 'note'].includes(String(data.itemType)) &&
    (key || (typeof data.DOI === 'string' && data.DOI.trim().toLowerCase() === doi)));
  if (matches.length === 1) return matches[0];
  throw failure(matches.length ? 409 : 404, matches.length ? 'ZOTERO_AMBIGUOUS' : 'ZOTERO_ITEM_MISSING',
    matches.length ? 'More than one Zotero paper matches. Enter its exact item key.' : 'The paper is not in this Zotero library.');
}

function requireConnection(user: number): Connection {
  const account = loadConnection(user);
  if (!account) throw failure(409, 'ZOTERO_RECONNECT', 'Connect a Zotero cloud account before syncing.');
  return account;
}

function paperSummary(account: Connection, item: CloudItem) {
  const { title, DOI, date, creators, tags, collections, itemType } = item.data;
  return { key: item.key, title, DOI, date, creators, tags, collections, itemType,
    url: 'https://www.zotero.org/users/' + account.userId + '/items/' + item.key };
}

async function readPage(account: Connection, path: string, params: URLSearchParams, signal: AbortSignal) {
  const response = await request(account.apiKey, '/users/' + account.userId + path + '?' + params, signal);
  const items = await response.json() as CloudItem[];
  const total = Number(response.headers.get('Total-Results') ?? items.length);
  const nextStart = Number(params.get('start')) + items.length;
  return { items, total, nextStart: items.length && nextStart < total ? nextStart : null };
}

/** Lists a bounded page of papers or collections for the local Zotero agent CLI. */
export async function listZoteroLibrary(user: number, options: {
  collections?: boolean; query?: string; collection?: string; tag?: string; limit: number; start: number;
}, signal: AbortSignal) {
  const account = requireConnection(user);
  const params = new URLSearchParams({ limit: String(options.limit), start: String(options.start) });
  if (options.query) {
    params.set('q', options.query);
    params.set('qmode', 'everything');
  }
  if (options.tag) params.set('tag', options.tag);
  const path = options.collections ? '/collections'
    : (options.collection ? '/collections/' + options.collection : '') + '/items/top';
  if (!options.collections) params.set('itemType', '-attachment');
  const result = await readPage(account, path, params, signal);
  const items = options.collections ? result.items : result.items.filter(({ data }) =>
    !['note', 'annotation', 'attachment'].includes(String(data.itemType)));
  return { ...result, items: items.map((item) => options.collections
    ? { key: item.key, name: item.data.name, parentCollection: item.data.parentCollection }
    : paperSummary(account, item)) };
}

/** Resolves an exact paper and optionally reads its Zotero notes and highlights for the local agent CLI. */
export async function readZoteroPaper(user: number, reference: string, includeChildren: boolean, signal: AbortSignal) {
  if (!Object.keys(parseReference(reference)).length) {
    throw failure(400, 'ZOTERO_BAD_REFERENCE', 'Provide the DOI or exact Zotero item key.');
  }
  const account = requireConnection(user);
  const paper = await findPaper(account, '/users/' + account.userId, reference, signal);
  const summary = paperSummary(account, paper);
  if (!includeChildren) return summary;

  const options = new URLSearchParams({ limit: '100' });
  const children = await readPage(account, '/items/' + paper.key + '/children', options, signal);
  const attachments = children.items.filter(({ data }) =>
    data.itemType === 'attachment' && data.contentType === 'application/pdf');
  const pdfs = [];
  for (const { key, data } of attachments.slice(0, 10)) {
    const annotations = await readPage(account, '/items/' + key + '/children',
      new URLSearchParams({ limit: '100', itemType: 'annotation' }), signal);
    pdfs.push({ key, filename: data.filename, md5: data.md5,
      annotations: annotations.items.map(({ key, data }) => ({
        key, type: data.annotationType, pageLabel: data.annotationPageLabel, position: data.annotationPosition,
        quote: data.annotationText, comment: data.annotationComment, tags: data.tags,
      })), annotationsTruncated: annotations.nextStart !== null });
  }
  return { ...summary, pdfs, childrenTruncated: children.nextStart !== null || attachments.length > pdfs.length,
    notes: children.items.filter(({ data }) => data.itemType === 'note').map(({ key, data }) =>
      ({ key, html: data.note, tags: data.tags })) };
}

async function locatePdf(account: Connection, path: string, parent: string, input: SyncInput,
  signal: AbortSignal, openFile: typeof openWorkspaceFile) {
  const source = input.workspace;
  if (!source || !input.notes.some((note) => note.region)) return;
  const response = await request(account.apiKey, path + '/items/' + parent + '/children?itemType=attachment&limit=100', signal);
  const children = await response.json() as CloudItem[];
  const attachments = children.filter(({ data }) => data.contentType === 'application/pdf' &&
    typeof data.md5 === 'string' && /^[a-f\d]{32}$/i.test(data.md5) && !data.deleted);
  if (!attachments.length) return;
  if (pdfReads >= 2) throw failure(503, 'ZOTERO_BUSY', 'PDF verification is busy.');
  pdfReads++;
  try {
    const file = await openFile(source.projectId, source.path);
    if (file.contentType !== 'application/pdf' || file.size > MAX_PDF) {
      file.stream.destroy();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    const hash = createHash('md5');
    try {
      for await (const chunk of file.stream) {
        signal.throwIfAborted();
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > MAX_PDF) return;
        hash.update(buffer);
        chunks.push(buffer);
      }
    } finally { file.stream.destroy(); }
    const checksum = hash.digest('hex');
    const candidates = attachments.filter(({ data }) => String(data.md5).toLowerCase() === checksum);
    if (candidates.length !== 1) return;

    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(Buffer.concat(chunks, size)), isEvalSupported: false });
    try {
      const pdf = await task.promise;
      if (JSON.stringify(pdf.fingerprints) !== source.edition) return;
      const rects = new Map<string, number[]>();
      for (const note of input.notes) {
        if (!note.region || note.page > pdf.numPages) continue;
        signal.throwIfAborted();
        const viewport = (await pdf.getPage(note.page)).getViewport({ scale: 1 });
        const [x, y, w, h] = note.region;
        const [x0, y0] = viewport.convertToPdfPoint(x * viewport.width, y * viewport.height);
        const [x1, y1] = viewport.convertToPdfPoint(Math.min(1, x + w) * viewport.width, Math.min(1, y + h) * viewport.height);
        rects.set(note.id, [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)]
          .map((value) => Math.round(value * 1000) / 1000));
      }
      return { attachment: candidates[0].key, rects };
    } finally { await task.destroy(); }
  } catch (error) {
    if (signal.aborted) throw error;
    // The source excerpt still belongs in a child note if geometry cannot be verified.
    return;
  } finally { pdfReads--; }
}

function noteKey(parent: string, id: string): string {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from(createHash('sha256').update('cloudcli-paper-note-v1:' + parent + ':' + id).digest().subarray(0, 8),
    (byte) => alphabet[byte % alphabet.length]).join('');
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
}

function sameField(field: string, expected: unknown, value: unknown): boolean {
  if (field === 'annotationPosition') {
    try {
      if (typeof expected === 'string') expected = JSON.parse(expected) as unknown;
      if (typeof value === 'string') value = JSON.parse(value) as unknown;
    } catch { return false; }
  }
  return JSON.stringify(expected) === JSON.stringify(value);
}

/** Sends selected notes and additive tags to an existing paper in the connected Zotero cloud library. */
export async function syncZoteroPaper(user: number, input: SyncInput, signal: AbortSignal, openFile = openWorkspaceFile) {
  const account = requireConnection(user);
  const path = '/users/' + account.userId;
  const paper = await findPaper(account, path, input.reference, signal);
  const keys = input.notes.map((note) => noteKey(paper.key, note.id));
  const pdf = input.notes.length ? await locatePdf(account, path, paper.key, input, signal, openFile) : undefined;
  const existing = keys.length ? await (await request(account.apiKey, path + '/items?' + new URLSearchParams({
    itemKey: keys.join(','), includeTrashed: '1', limit: '25',
  }), signal)).json() as CloudItem[] : [];
  const changes: { key: string; version: number; [field: string]: unknown }[] = [];
  const recordKeys = new Map<string, string>();
  let highlights = 0;
  let childNotes = 0;
  const conflicts: string[] = [];

  const oldTags = Array.isArray(paper.data.tags) ? paper.data.tags as { tag: string; type?: number }[] : [];
  const newTags = input.tags.filter((tag) => !oldTags.some((entry) => entry.tag === tag));
  input.notes.forEach((note, i) => {
    const key = keys[i];
    const previous = existing.find((entry) => entry.key === key);
    const rect = pdf?.rects.get(note.id);
    const highlight = Boolean(pdf && rect && previous?.data.itemType !== 'note');
    const position = { pageIndex: note.page - 1, rects: [rect] };
    const fields: Record<string, unknown> = highlight && pdf ? {
      itemType: 'annotation', parentItem: pdf.attachment, annotationType: 'highlight',
      annotationText: note.quote, annotationComment: note.comment, annotationColor: '#ffd400',
      annotationPageLabel: String(note.page), annotationSortIndex: String(note.page - 1).padStart(5, '0') + '|000000|00000',
      annotationPosition: JSON.stringify(position),
    } : {
      itemType: 'note', parentItem: paper.key,
      note: '<p>PDF p. ' + note.page + ' · ' + escapeHtml(note.category) + '</p>'
        + (note.quote ? '<blockquote>' + escapeHtml(note.quote) + '</blockquote>' : '') + '<p>' + escapeHtml(note.comment) + '</p>',
    };
    const marker = 'zotero.synced.' + user + '.' + account.userId + '.' + key;
    const lastVersion = appConfigDb.get(marker);
    const unchanged = previous && !previous.data.deleted &&
      Object.entries(fields).every(([field, value]) => sameField(field, value, previous.data[field]));
    if (previous && (!unchanged && (previous.data.deleted || previous.data.itemType !== fields.itemType ||
      previous.data.parentItem !== fields.parentItem || lastVersion !== String(previous.version)))) {
      conflicts.push(note.id);
      return;
    }
    if (!previous && lastVersion) {
      conflicts.push(note.id);
      return;
    }
    if (highlight) highlights++; else childNotes++;
    if (unchanged) {
      appConfigDb.set(marker, String(previous.version));
      return;
    }
    recordKeys.set(key, marker);
    changes.push({ ...previous?.data, key, version: previous?.version ?? 0, ...fields });
  });

  if (newTags.length) await request(account.apiKey, path + '/items/' + paper.key, signal, {
    method: 'PATCH', headers: { 'If-Unmodified-Since-Version': String(paper.version) },
    body: JSON.stringify({ tags: [...oldTags, ...newTags.map((tag) => ({ tag }))] }),
  });

  let failed = 0;
  if (changes.length) {
    const result = await (await request(account.apiKey, path + '/items', signal, { method: 'POST',
      body: JSON.stringify(changes) })).json() as {
      successful?: Record<string, CloudItem>; unchanged?: Record<string, string>; failed?: Record<string, unknown>;
    };
    for (const item of Object.values(result.successful ?? {})) {
      const marker = recordKeys.get(item.key);
      if (marker) appConfigDb.set(marker, String(item.version));
    }
    const completed = new Set([...Object.keys(result.successful ?? {}), ...Object.keys(result.unchanged ?? {})]);
    changes.forEach((change, i) => {
      if (completed.has(String(i))) return;
      failed++;
      if (change.itemType === 'annotation') highlights--;
      if (change.itemType === 'note') childNotes--;
    });
  }
  return { title: String(paper.data.title ?? ''), url: 'https://www.zotero.org/users/' + account.userId + '/items/' + paper.key,
    tagsAdded: newTags.length, highlights, childNotes, conflicts: conflicts.length, failed };
}
