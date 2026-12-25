import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { isWorkspaceProjectVisible } from '@/shared/utils.js';

type Entry = { file: string; terms: string; ledger: boolean; shortcut?: string };
type Index = Map<string, Entry[]>;
const LEDGERS = ['research.md', 'PROJECT.md', 'STATUS.md', 'README.md'];
const MAX_AGE_MS = 60_000;
let cache: { root: string; expires: number; entries: Promise<Index> } | undefined;

// Keep only short, printable, relative Markdown references suitable for the preview.
function safeName(name: string) {
  return /^[\p{L}\p{N}][\p{L}\p{N} ._（）()【】·—-]{0,95}$/u.test(name);
}

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

async function directory(folder: string) {
  return (await readdir(folder, { withFileTypes: true }).catch(() => []))
    .filter(item => safeName(item.name)).slice(0, 512);
}

/** Rebuilds the optional workspace lookup from the registry and shallow directory metadata. No document bodies. */
export async function buildResearchIndex(root: string): Promise<Index> {
  const registry = path.join(root, 'registry.json');
  const info = await lstat(registry);
  if (!info.isFile() || info.size > 1_000_000) return new Map();
  const data = JSON.parse(await readFile(registry, 'utf8'));
  if (!Array.isArray(data?.papers)) return new Map();
  const titles = new Map<string, string>();
  const external = new Map<string, string>();
  for (const paper of data.papers.slice(0, 256)) {
    if (typeof paper?.directory !== 'string' || !safeName(paper.directory)) continue;
    titles.set(paper.directory, [paper.alias, paper.title_zh, paper.title_en].filter(v => typeof v === 'string').join(' '));
    if (typeof paper.canonical_root === 'string') external.set(paper.canonical_root, paper.directory);
  }

  const index: Index = new Map();
  const visited = new Set<string>();
  async function add(folder: string) {
    const actual = await realpath(folder).catch(() => '');
    if (!actual || visited.has(actual) || !isWorkspaceProjectVisible(actual)
      || !(actual === root || actual.startsWith(root + path.sep) || external.get(actual) === path.basename(folder))) return;
    visited.add(actual);
    const items = await directory(actual);
    const files = items.filter(item => item.isFile()).map(item => item.name);
    const ledger = LEDGERS.find(name => files.includes(name));
    const entries: Entry[] = [];
    const name = path.basename(actual);
    if (ledger) {
      const id = path.basename(folder);
      entries.push({
        file: path.join(actual, ledger), terms: id + ' ' + (titles.get(id) ?? ''), ledger: true,
        shortcut: actual !== folder ? path.join(folder, ledger) : undefined,
      });
    }
    function addNotes(names: string[], base: string) {
      for (const file of names) {
        if (/\.md$/i.test(file) && !/^(?:AGENTS?|README|STATUS|PROJECT|research)(?:[._-]|$)/i.test(file)) {
          entries.push({ file: path.join(base, file), terms: file.slice(0, -3), ledger: false });
        }
      }
    }
    if (name === '综述') addNotes(files, actual);
    if (items.some(item => item.name === 'deliverables' && item.isDirectory())) {
      const dir = path.join(actual, 'deliverables');
      addNotes((await directory(dir)).filter(item => item.isFile()).map(item => item.name), dir);
    }
    index.set(actual, entries);
    if (actual === root) {
      for (const item of items) {
        if (titles.has(item.name) || /^(?:Q\d+-|paper_industry_ai$|综述$)/.test(item.name)) {
          await add(path.join(actual, item.name));
        }
      }
    } else if (/^Q\d+-/.test(name) && items.some(item => item.name === 'paper' && item.isDirectory())) {
      const papers = path.join(actual, 'paper');
      const children = await directory(papers);
      for (const child of children) {
        if (child.isDirectory()) await add(path.join(papers, child.name));
      }
      // A manuscript shortcut may be the only localized name for an otherwise English project directory.
      for (const alias of children.filter(child => child.isSymbolicLink())) {
        const target = await realpath(path.join(papers, alias.name)).catch(() => '');
        const owner = children.find(child => child.isDirectory() && target.startsWith(path.join(papers, child.name) + path.sep));
        const ledger = owner && index.get(path.join(papers, owner.name))?.find(entry => entry.ledger);
        if (ledger) ledger.terms += ' ' + alias.name;
      }
    }
  }
  await add(root);
  return index;
}

// Chinese topic fragments and paper IDs are useful even when a conversational query is not a literal title.
function score(query: string, entry: Entry) {
  let rank = 0;
  const titles = entry.terms.toLowerCase().split(/\s+/);
  for (const word of titles) {
    const key = normalize(word);
    if (key.length >= 3 && query.includes(key)) rank = Math.max(rank, 100 + key.length);
    for (const part of key.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {
      if (query.includes(part[1]) && !/^(?:综述|文献|论文|研究|方法|分析|问题|实验|结果|学习|现状|评价|意见|提取|大纲)$/.test(part[1])) rank++;
    }
  }
  if (rank === 1 && !['综述', '审稿', '大纲', '精读'].some(word => query.includes(word) && entry.terms.includes(word))) return 0;
  if (!rank || entry.ledger) return rank;
  // Prefer the main text over secondary material unless the user named the latter.
  const kind = /大纲|审稿|精读|路线|汇报|ppt|框架/i.exec(entry.terms)?.[0].toLowerCase();
  if (kind) return query.includes(kind) ? rank + 10 : rank * 0.5;
  return rank;
}

/** Resolve at most one verified pointer in a DB-selected project. Fail closed if the optional index is unavailable. */
export async function suggestResearchFile(projectPath: string, draft: string): Promise<string | undefined> {
  const configured = process.env.CLOUDCLI_RESEARCH_ROOT;
  if (!configured || !path.isAbsolute(configured) || !isWorkspaceProjectVisible(projectPath)) return;
  try {
    const [root, project] = await Promise.all([realpath(configured), realpath(projectPath)]);
    if (!cache || cache.root !== root || cache.expires <= Date.now()) {
      cache = { root, expires: Date.now() + MAX_AGE_MS, entries: buildResearchIndex(root) };
    }
    const index = await cache.entries;
    const own = index.get(project);
    if (!own || !isWorkspaceProjectVisible(project)) return;
    const query = normalize(draft);
    const hits = [...index].flatMap(([dir, entries]) =>
      dir === project || dir.startsWith(project + path.sep) ? entries : entries.filter(entry => project === root && entry.shortcut))
      .map(entry => ({ entry, rank: score(query, entry) }))
      .filter(hit => hit.rank > 0).sort((a, b) => b.rank - a.rank);
    const best = hits[0]?.rank > (hits[1]?.rank ?? 0) ? hits[0].entry : own.find(entry => entry.ledger);
    if (!best) return;
    const pointer = project === root && best.shortcut ? best.shortcut : best.file;
    if (await realpath(pointer) !== best.file || !(await lstat(best.file)).isFile()) return;
    const file = path.relative(project, pointer).split(path.sep).join('/');
    if (file.length <= 144 && !draft.includes(file) && file.split('/').every(safeName)) return file;
  } catch {
    // Stale links and missing or invalid registries must never prevent an ordinary edit.
  }
}
