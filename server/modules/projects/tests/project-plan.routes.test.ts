import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import type { NextFunction, Request, Response } from 'express';

import { closeConnection, initializeDatabase, projectsDb } from '@/modules/database/index.js';
import { AppError } from '@/shared/utils.js';

test('project plan HTTP routes persist plans, reject stale revisions and refuse invalid inputs', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'project-plan-routes-'));
  const previousPath = process.env.DATABASE_PATH;
  closeConnection();
  process.env.DATABASE_PATH = path.join(directory, 'auth.db');
  await initializeDatabase();
  const app = express();
  app.use(express.json());
  const { default: router } = await import('@/modules/projects/projects.routes.js');
  app.use('/api/projects', router);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    res.status(error instanceof AppError ? error.statusCode : 500).json({ error: String(error) });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => { server.on('listening', resolve); });
  try {
    const project = projectsDb.createProjectPath(path.join(directory, 'workspace')).project!;
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/projects/${project.project_id}/plan`;
    const initial = await fetch(base).then((response) => response.json()) as { data: { plan: { revision: number } } };
    assert.equal(initial.data.plan.revision, 0);
    const body = { goal: 'Review evidence', notes: 'Keep sources', tasks: [{ id: 'one', title: 'Read', status: 'doing' }], revision: 0 };
    const put = (value: unknown) => fetch(base, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    assert.equal((await put(body)).status, 200);
    const persisted = await fetch(base).then((response) => response.json()) as { data: { plan: typeof body } };
    assert.equal(persisted.data.plan.goal, body.goal);
    assert.equal(persisted.data.plan.revision, 1);
    assert.equal((await put(body)).status, 409);
    assert.equal((await put({ ...body, revision: 1, tasks: [{ id: 'bad', title: 'X', status: 'invalid' }] })).status, 400);
    assert.equal((await fetch(base.replace(project.project_id, 'missing'))).status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeConnection();
    if (previousPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});
