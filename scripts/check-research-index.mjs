// Run after build:server. Prints a navigation snapshot only; no manuscript contents or conversation data.
import assert from 'node:assert/strict';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { buildResearchIndex, suggestResearchFile } from '../dist-server/server/modules/user/research-index.service.js';

const input = process.argv[2] || process.env.CLOUDCLI_RESEARCH_ROOT;
assert.ok(input && path.isAbsolute(input), 'Pass the absolute papers directory containing registry.json.');
const root = await realpath(input);
process.env.CLOUDCLI_RESEARCH_ROOT = root;
const index = await buildResearchIndex(root);
assert.ok(index.size, 'No research workspaces indexed');
const registry = JSON.parse(await readFile(path.join(root, 'registry.json'), 'utf8'));
const files = [];
const seen = new Set();

for (const [, entries] of index) {
  for (const {file, ledger, shortcut} of entries) {
    const pointer = shortcut || file;
    const relative = path.relative(root, pointer);
    assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative), 'Unregistered external path');
    assert.equal(await realpath(pointer), file);
    assert.ok((await stat(file)).isFile());
    assert.ok(!seen.has(file), 'Duplicate canonical path');
    seen.add(file);
    files.push({ file: relative, kind: ledger ? 'ledger' : 'note' });
  }
}

const registered = [];
for (const record of registry.papers) {
  const folder = await realpath(path.join(root, record.directory));
  const ledger = index.get(folder)?.find(entry => entry.ledger);
  assert.ok(ledger, 'Missing ledger for ' + record.paper_id);
  const pointer = await suggestResearchFile(root, record.paper_id);
  assert.ok(pointer, 'No match for ' + record.paper_id);
  assert.equal(await realpath(path.join(root, pointer)), ledger.file, 'Wrong match for ' + record.paper_id);
  registered.push({ id: record.paper_id, file: pointer, redirect: registry.redirects?.[record.paper_id] });
}

console.log(JSON.stringify({ checkedAt: new Date().toISOString(), registered, files }, null, 2));
