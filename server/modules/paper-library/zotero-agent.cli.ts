import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { getConnection, projectsDb } from '@/modules/database/index.js';
import { openWorkspaceFile, previewWorkspacePdfPage } from '@/modules/file-tree/index.js';
import { AppError } from '@/shared/utils.js';

import { listZoteroLibrary, parseZoteroSync, readZoteroPaper, syncZoteroPaper, zoteroCloudStatus } from './services/zotero-cloud.service.js';

const help = `zotero-agent status
zotero-agent collections [--limit 25] [--start 0]
zotero-agent search [phrase] [--collection KEY] [--tag LABEL] [--limit 25] [--start 0]
zotero-agent paper <DOI-or-item-key>
zotero-agent prepare <plan.json|->
zotero-agent sync <plan.json|->

prepare is read-only. sync writes the selected tags and notes to Zotero.`;

type PlanNote = { id?: string; page: number; category: string; quote: string; comment: string; kind?: 'highlight' | 'note' };
type Plan = { reference: string; tags: string[]; notes: PlanNote[]; project?: string; pdf?: string };
type Preview = { page: number; excerpt: string; areas: number[][]; fingerprints: [string, string | null] };

function noteId(paper: string, note: PlanNote, quote: string): string {
  const hash = createHash('sha256').update(JSON.stringify([paper, note.page, note.category, quote])).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

async function prepare(user: number, filename: string, signal: AbortSignal) {
  const raw = await readFile(filename === '-' ? '/dev/stdin' : filename, 'utf8');
  if (Buffer.byteLength(raw) > 512_000) throw new Error('The sync plan is too large.');
  const plan = JSON.parse(raw) as Plan;
  if (!plan || !Array.isArray(plan.notes)) throw new Error('Provide a plan with a notes array.');

  // Validate IDs, lengths and fields before reading the PDF or calling Zotero.
  const notes = plan.notes.map((note) => {
    if (!note || typeof note.quote !== 'string' || !note.quote.trim()
      || (note.kind !== undefined && note.kind !== 'highlight' && note.kind !== 'note')) {
      throw new Error('Every note needs a short, nonempty PDF quote and a valid kind.');
    }
    const quote = note.quote.trim().replace(/\s+/g, ' ');
    return { ...note, quote };
  });
  parseZoteroSync({ reference: plan.reference, tags: plan.tags, notes: notes.map((note, index) =>
    ({ ...note, id: note.id ?? noteId(String(index), note, note.quote), region: undefined })) });

  const paper = await readZoteroPaper(user, plan.reference, false, signal);
  let workspace: { projectId: string; path: string; edition: string } | undefined;
  const verifiedNotes = [];
  if (notes.length) {
    if (!plan.project || !isAbsolute(plan.project) || !plan.pdf) {
      throw new Error('Provide an absolute registered CloudCLI project path and a PDF inside it.');
    }
    const projectPath = await realpath(plan.project);
    const project = projectsDb.getProjectPath(projectPath);
    if (!project) throw new Error('The PDF project is not registered in CloudCLI.');
    const filePath = await realpath(resolve(projectPath, plan.pdf));
    const localPath = relative(projectPath, filePath);
    if (!localPath || isAbsolute(localPath) || localPath === '..' || localPath.startsWith('../')) {
      throw new Error('The PDF must be inside the selected project.');
    }
    const before = await stat(filePath);
    for (const note of notes) {
      const file = await openWorkspaceFile(project.project_id, localPath);
      const result = await previewWorkspacePdfPage(file, { page: note.page, quote: note.quote, region: '' }, signal) as Preview;
      if (result.page !== note.page || !result.excerpt || !result.areas.length) {
        throw new Error(`Quote was not found exactly once on PDF page ${note.page}. Check the PDF text and page number.`);
      }
      const edition = JSON.stringify(result.fingerprints);
      if (workspace && edition !== workspace.edition) throw new Error('The PDF changed while checking quotes.');
      workspace = { projectId: project.project_id, path: localPath, edition };
      verifiedNotes.push({
        id: note.id ?? noteId(paper.key, note, note.quote), page: note.page, category: note.category,
        quote: note.quote, comment: note.comment,
        region: note.kind !== 'note' && result.areas.length === 1 ? result.areas[0].join(',') : undefined,
      });
    }
    const after = await stat(filePath);
    if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error('The PDF changed while checking quotes.');
    }
  }
  const payload = { reference: paper.key, tags: plan.tags, notes: verifiedNotes, workspace };
  return { paper, payload, syncInput: parseZoteroSync(payload) };
}

function numberOption(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('Pagination options must be integers within the supported range.');
  }
  return value;
}

async function run() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help') {
    console.log(help);
    return;
  }
  // Local CLI runs as the CloudCLI service owner. Never guess a user's connection on multi-user deployments.
  const users = getConnection().prepare('SELECT id FROM users WHERE is_active = 1 LIMIT 2').all() as { id: number }[];
  if (users.length !== 1) throw new Error('This local command requires exactly one active CloudCLI user.');
  const user = users[0].id;
  const signal = AbortSignal.timeout(180_000);
  if (command === 'status' && !args.length) return zoteroCloudStatus(user);
  if (command === 'search' || command === 'collections') {
    const options = { limit: { type: 'string' }, start: { type: 'string' } } as const;
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: command === 'collections'
      ? options : { ...options, collection: { type: 'string' }, tag: { type: 'string' } } });
    if (positionals.length > (command === 'collections' ? 0 : 1)) throw new Error(help);
    const collection = 'collection' in values ? values.collection as string | undefined : undefined;
    const tag = 'tag' in values ? values.tag as string | undefined : undefined;
    if (collection && !/^[23456789A-NP-Z]{8}$/.test(collection)) throw new Error('Invalid collection key.');
    return listZoteroLibrary(user, { collections: command === 'collections', query: positionals[0], collection, tag,
      limit: numberOption(values.limit, 25, 1, 100), start: numberOption(values.start, 0, 0, Number.MAX_SAFE_INTEGER) }, signal);
  }
  if (command === 'paper' && args.length === 1) return readZoteroPaper(user, args[0], true, signal);
  if ((command === 'prepare' || command === 'sync') && args.length === 1) {
    const { paper, payload, syncInput } = await prepare(user, args[0], signal);
    if (command === 'prepare') return { paper, payload };
    const result = await syncZoteroPaper(user, syncInput, signal);
    if (result.failed || result.conflicts) process.exitCode = 2;
    return result;
  }
  throw new Error(help);
}

try {
  const output = await run();
  if (output !== undefined) console.log(JSON.stringify(output, null, 2));
} catch (error) {
  const message = error instanceof SyntaxError ? 'Invalid JSON plan.' : error instanceof Error ? error.message : 'Zotero command failed.';
  console.error(JSON.stringify({ error: message, ...(error instanceof AppError ? { code: error.code } : {}) }));
  process.exitCode = 1;
}
