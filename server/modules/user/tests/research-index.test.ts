import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import express from 'express';

import { buildResearchIndex, suggestResearchFile } from '../research-index.service.js';
import { createUserRouter } from '../user.routes.js';

async function fixture(t: TestContext) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-draft-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = path.join(base, 'papers');
  const project = path.join(root, 'paper_industry_ai');
  const other = path.join(root, 'Q1-方向', 'paper', 'example');
  const external = path.join(base, 'external');
  for (const dir of [project + '/deliverables', other, external]) await mkdir(dir, { recursive: true });
  for (const entry of ['README.md', 'paper_industry_ai/README.md', 'Q1-方向/paper/example/PROJECT.md']) {
    await writeFile(path.join(root, entry), 'private text not for the editor');
  }
  for (const file of ['叠衣与决策_方法综述.md', '叠衣与决策_综述大纲.md', '叠衣与决策_审稿意见.md']) {
    await writeFile(path.join(project, 'deliverables', file), 'private text not for the editor');
  }
  await writeFile(path.join(external, 'STATUS.md'), 'private');
  await symlink(external, path.join(root, 'paper-02'));
  await symlink(external, path.join(root, 'Q3-broken'));
  await symlink(project, path.join(base, 'shortcut'));
  await symlink(path.join(external, 'STATUS.md'), path.join(project, 'deliverables', '外部研究资料.md'));
  await writeFile(path.join(root, 'registry.json'), JSON.stringify({
    papers: [{ directory: 'paper-02', canonical_root: external, title_zh: '知识学习' }],
  }));
  for (const [key, value] of Object.entries({
    CLOUDCLI_RESEARCH_ROOT: root, CLOUDCLI_SESSION_ROOT: base,
    CLOUDCLI_DRAFT_REFINEMENT_URL: 'http://127.0.0.1/mock-editor', CLOUDCLI_DRAFT_REFINEMENT_MODEL: 'fixture',
  })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
  return { root, base, project, other };
}

test('a project gets one in-scope reference, with separate ranking for an outline and review', async t => {
  const { root, base, project, other } = await fixture(t);
  const index = await buildResearchIndex(root);
  assert.equal(index.get(project)?.length, 4);
  assert.equal(JSON.stringify([...index]).includes('private'), false);
  assert.equal(await suggestResearchFile(project, '叠衣服的综述'), 'deliverables/叠衣与决策_方法综述.md');
  assert.equal(await suggestResearchFile(project, '评价叠衣综述大纲'), 'deliverables/叠衣与决策_综述大纲.md');
  assert.equal(await suggestResearchFile(path.join(base, 'shortcut'), '看一下叠衣的审稿意见'), 'deliverables/叠衣与决策_审稿意见.md');
  assert.equal(await suggestResearchFile(root, 'PAPER-02 的研究问题'), 'paper-02/STATUS.md');
  assert.equal(await suggestResearchFile(other, '评价叠衣综述'), 'PROJECT.md');
  assert.equal(await suggestResearchFile(base, '叠衣综述'), undefined);
  assert.equal(await suggestResearchFile(other, '看看 PROJECT.md'), undefined);
  assert.equal(await suggestResearchFile(project, '外部研究资料'), 'README.md');
  await rm(path.join(project, 'deliverables', '叠衣与决策_方法综述.md'));
  assert.equal(await suggestResearchFile(project, '叠衣综述'), undefined);
});

test('missing, malformed, or out-of-scope indexes quietly omit references', async t => {
  const { project, root } = await fixture(t);
  await writeFile(path.join(root, 'registry.json'), 'broken');
  assert.equal(await suggestResearchFile(project, '叠衣综述'), undefined);
  process.env.CLOUDCLI_RESEARCH_ROOT = '/not-a-project';
  assert.equal(await suggestResearchFile(project, '叠衣综述'), undefined);
  process.env.CLOUDCLI_SESSION_ROOT = '/other-workspace';
  assert.equal(await suggestResearchFile(project, '叠衣综述'), undefined);
});

test('draft route isolates the selected project and sends just the draft in one editor call', async t => {
  const { project } = await fixture(t);
  const draft = '评价一下叠衣综述';
  const realFetch = globalThis.fetch;
  let focus = 'evidence';
  const editor = t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    assert.equal(body.messages.length, 2);
    assert.deepEqual(body.messages[1], { role: 'user', content: draft });
    assert.equal(JSON.stringify(body).includes('private'), false);
    assert.equal(JSON.stringify(body).includes('deliverables'), false);
    const content = body.response_format ? JSON.stringify({ text: draft, focus, questions: [] }) : draft;
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  const lookup = t.mock.fn((id: number, projectId: string) => id === 1 && projectId === 'registered' ? project : null);
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { id: Number(req.get('x-user')) } });
    next();
  }, createUserRouter({} as Parameters<typeof createUserRouter>[0], lookup));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const post = async (mode: string, user: string, projectId: string) => {
    const response = await realFetch('http://127.0.0.1:' + address.port + '/drafts/refine', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': user },
      body: JSON.stringify({ mode, projectId, draft, messages: ['private'], projectPath: project }),
    });
    assert.equal(response.status, 200);
    return response.json() as Promise<Record<string, unknown>>;
  };
  assert.deepEqual(await post('organize', '1', 'registered'), {
    text: draft, focus: 'evidence', questions: [], source: 'deliverables/叠衣与决策_方法综述.md',
  });
  assert.equal(editor.mock.callCount(), 1);
  assert.deepEqual(await post('polish', '1', 'registered'), { text: draft, questions: [] });
  assert.equal(lookup.mock.callCount(), 1);
  focus = 'arbitrary text';
  assert.deepEqual(await post('organize', '1', project), { text: draft, questions: [] });
  assert.deepEqual(await post('organize', '2', 'registered'), { text: draft, questions: [] });
  assert.equal(editor.mock.callCount(), 4);
});
