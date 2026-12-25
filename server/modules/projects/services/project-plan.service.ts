import { appConfigDb, projectsDb } from '@/modules/database/index.js';
import type { ProjectPlan } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type PlanStorage = {
  projectExists: (id: string) => boolean;
  get: (key: string) => string | null;
  set: (key: string, value: string) => void;
};

const storage: PlanStorage = {
  projectExists: (id) => Boolean(projectsDb.getProjectPathById(id)),
  get: (key) => appConfigDb.get(key),
  set: (key, value) => appConfigDb.set(key, value),
};

function requireProject(id: string, store: PlanStorage): string {
  if (!store.projectExists(id)) throw new AppError('Project not found', { code: 'PROJECT_NOT_FOUND', statusCode: 404 });
  return `project-plan:${id}`;
}

/** Used by project routes and tests to read a project-local checklist without changing files or native sessions. */
export function readProjectPlan(id: string, store: PlanStorage = storage): ProjectPlan {
  const value = store.get(requireProject(id, store));
  if (!value) return { goal: '', notes: '', tasks: [], pinnedReferences: [], revision: 0, updatedAt: null };
  const plan = JSON.parse(value) as ProjectPlan;
  return { ...plan, pinnedReferences: Array.isArray(plan.pinnedReferences) ? plan.pinnedReferences : [] };
}

/** Used by project routes to validate and atomically save a revision-checked plan. Synchronous reads/writes cannot interleave on this server. */
export function saveProjectPlan(id: string, input: unknown, store: PlanStorage = storage): ProjectPlan {
  const key = requireProject(id, store);
  const badInput = () => new AppError('Invalid project plan', { code: 'INVALID_PROJECT_PLAN', statusCode: 400 });
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw badInput();
  const body = input as Record<string, unknown>;
  if (typeof body.goal !== 'string' || body.goal.length > 10000 || typeof body.notes !== 'string'
    || body.notes.length > 20000 || !Array.isArray(body.tasks) || body.tasks.length > 200
    || !Number.isSafeInteger(body.revision) || Number(body.revision) < 0) throw badInput();
  const tasks: ProjectPlan['tasks'] = [];
  const ids = new Set<string>();
  for (const item of body.tasks) {
    if (!item || typeof item !== 'object') throw badInput();
    const task = item as Record<string, unknown>;
    if (typeof task.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(task.id)
      || ids.has(task.id) || typeof task.title !== 'string' || !task.title.trim() || task.title.length > 1000
      || !['todo', 'doing', 'done'].includes(String(task.status))) throw badInput();
    ids.add(task.id);
    tasks.push({ id: task.id, title: task.title.trim(), status: task.status as 'todo' | 'doing' | 'done' });
  }
  const referencesInput = body.pinnedReferences ?? [];
  if (!Array.isArray(referencesInput) || referencesInput.length > 50) throw badInput();
  const pinnedReferences: NonNullable<ProjectPlan['pinnedReferences']> = [];
  const referenceIds = new Set<string>();
  for (const item of referencesInput) {
    if (!item || typeof item !== 'object') throw badInput();
    const reference = item as Record<string, unknown>;
    if (typeof reference.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(reference.id)
      || referenceIds.has(reference.id) || typeof reference.title !== 'string' || !reference.title.trim() || reference.title.length > 200
      || typeof reference.path !== 'string' || !reference.path.trim() || reference.path.length > 1000
      || reference.path.startsWith('/') || reference.path.includes('\\')
      || reference.path.split('/').some((part) => !part || part === '.' || part === '..')) throw badInput();
    referenceIds.add(reference.id);
    pinnedReferences.push({ id: reference.id, title: reference.title.trim(), path: reference.path.trim() });
  }
  const current = readProjectPlan(id, store);
  if (body.revision !== current.revision) throw new AppError('Project plan changed on another device. Reload before saving.', {
    code: 'PROJECT_PLAN_CONFLICT', statusCode: 409,
  });
  const plan: ProjectPlan = {
    goal: body.goal, notes: body.notes, tasks, pinnedReferences, revision: current.revision + 1, updatedAt: new Date().toISOString(),
  };
  store.set(key, JSON.stringify(plan));
  return plan;
}
