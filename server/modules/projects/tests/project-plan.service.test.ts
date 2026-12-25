import assert from 'node:assert/strict';
import test from 'node:test';

import { readProjectPlan, saveProjectPlan } from '@/modules/projects/services/project-plan.service.js';
import { AppError } from '@/shared/utils.js';

const makeStore = () => {
  const values = new Map<string, string>();
  return {
    projectExists: (id: string) => ['one', 'two'].includes(id),
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => { values.set(key, value); },
  };
};
const input = { goal: 'Ship the project', notes: 'Need a decision', tasks: [{ id: 'step-one', title: ' First step ', status: 'todo' }], revision: 0 };

test('project plans persist independently and stale saves cannot overwrite another device', () => {
  const store = makeStore();
  assert.equal(readProjectPlan('one', store).revision, 0);
  assert.deepEqual(readProjectPlan('one', store).pinnedReferences, []);
  const saved = saveProjectPlan('one', input, store);
  assert.equal(saved.revision, 1);
  assert.equal(saved.tasks[0]?.title, 'First step');
  assert.ok(saved.updatedAt);
  assert.deepEqual(readProjectPlan('one', store), saved);
  assert.equal(readProjectPlan('two', store).goal, '');
  assert.throws(() => saveProjectPlan('one', { ...input, goal: 'Lost update' }, store),
    (error: unknown) => error instanceof AppError && error.statusCode === 409);
  assert.equal(readProjectPlan('one', store).goal, input.goal);
  const updated = saveProjectPlan('one', { ...saved, tasks: [{ ...saved.tasks[0], status: 'done' }] }, store);
  assert.equal(updated.tasks[0]?.status, 'done');
  assert.equal(updated.revision, 2);
});

test('plans refuse missing projects, invalid statuses, duplicate ids and excessive payloads', () => {
  const store = makeStore();
  assert.throws(() => saveProjectPlan('missing', input, store), (error: unknown) => error instanceof AppError && error.statusCode === 404);
  for (const invalid of [null, { ...input, revision: -1 }, { ...input, goal: 'x'.repeat(10001) },
    { ...input, tasks: [{ ...input.tasks[0], status: 'automatically-completed' }] },
    { ...input, tasks: [input.tasks[0], input.tasks[0]] }, { ...input, tasks: [{ ...input.tasks[0], title: '' }] }]) {
    assert.throws(() => saveProjectPlan('one', invalid, store), (error: unknown) => error instanceof AppError && error.statusCode === 400);
  }
  for (const pinnedReferences of [
    [{ id: 'ref', title: 'Route', path: '../outside.md' }],
    [{ id: 'ref', title: 'Route', path: '/etc/passwd' }],
    [{ id: 'ref', title: 'Route', path: 'research\\route.md' }],
  ]) {
    assert.throws(() => saveProjectPlan('one', { ...input, pinnedReferences }, makeStore()),
      (error: unknown) => error instanceof AppError && error.statusCode === 400);
  }
  assert.equal(readProjectPlan('one', store).revision, 0);
});
