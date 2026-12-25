import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { api } from '@/shared/api';
import type * as ApiModule from '@/shared/api';
import ProjectOverview from '@/modules/project-workspace/ProjectOverview';
import type { Project } from '@/shared/types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return { ...actual, api: { ...actual.api, projectPlan: vi.fn(), saveProjectPlan: vi.fn() } };
});
const getPlan = vi.mocked(api.projectPlan);
const savePlan = vi.mocked(api.saveProjectPlan);
const empty = { goal: '', notes: '', tasks: [], revision: 0, updatedAt: null };
const project: Project = { projectId: 'project-one', displayName: 'Research workspace', fullPath: '/workspace/one', sessions: [{ id: 'native-one', summary: 'Native Codex title', __provider: 'codex' }], sessionMeta: { total: 1 } };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

beforeEach(() => {
  getPlan.mockReset().mockResolvedValue(response({ data: { plan: empty } }));
  savePlan.mockReset().mockImplementation(async (_id, plan) => response({ data: { plan: { ...plan, revision: 1, updatedAt: '2026-11-01T00:00:00Z' } } }));
});
const setup = () => {
  const actions = { onNewSession: vi.fn(), onOpenSession: vi.fn(), onOpenFiles: vi.fn(), onOpenGit: vi.fn(), onOpenFile: vi.fn() };
  render(<ProjectOverview project={project} {...actions} />);
  return actions;
};

test('project overview routes files and native conversations and saves goals and task states', async () => {
  const actions = setup();
  await screen.findByPlaceholderText('projectOverview.goalPlaceholder');
  expect(screen.getByText('/workspace/one')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.newSession' }));
  expect(actions.onNewSession).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Native Codex title'));
  expect(actions.onOpenSession).toHaveBeenCalledWith('native-one');
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.files' }));
  expect(actions.onOpenFiles).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByPlaceholderText('projectOverview.goalPlaceholder'), { target: { value: 'Publish the result' } });
  fireEvent.change(screen.getByLabelText('projectOverview.newTask'), { target: { value: 'Read the sources' } });
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.add' }));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'doing' } });
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.save' }));
  await waitFor(() => expect(savePlan).toHaveBeenCalledTimes(1));
  expect(savePlan.mock.calls[0]?.[0]).toBe('project-one');
  expect(savePlan.mock.calls[0]?.[1]).toMatchObject({ goal: 'Publish the result', revision: 0, tasks: [{ title: 'Read the sources', status: 'doing' }] });
  await screen.findByText('projectOverview.saved');
});

test('project overview pins a project file, saves it, and opens it from the reference list', async () => {
  const actions = setup();
  await screen.findByPlaceholderText('projectOverview.goalPlaceholder');
  fireEvent.change(screen.getByLabelText('projectOverview.referenceTitle'), { target: { value: 'Research route' } });
  fireEvent.change(screen.getByLabelText('projectOverview.referencePath'), { target: { value: 'research/technical_route.md' } });
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.pinReference' }));
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.save' }));
  await waitFor(() => expect(savePlan).toHaveBeenCalledTimes(1));
  expect(savePlan.mock.calls[0]?.[1].pinnedReferences).toEqual([
    expect.objectContaining({ title: 'Research route', path: 'research/technical_route.md' }),
  ]);
  fireEvent.click(await screen.findByText('Research route'));
  expect(actions.onOpenFile).toHaveBeenCalledWith('research/technical_route.md');
});

test('a save conflict preserves the draft and offers explicit reload', async () => {
  savePlan.mockResolvedValue(response({ error: { message: 'Conflict', code: 'PROJECT_PLAN_CONFLICT' } }, 409));
  setup();
  await screen.findByPlaceholderText('projectOverview.goalPlaceholder');
  fireEvent.change(screen.getByPlaceholderText('projectOverview.goalPlaceholder'), { target: { value: 'Keep this draft' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'projectOverview.save' })); });
  expect((screen.getByPlaceholderText('projectOverview.goalPlaceholder') as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(screen.getByRole('alert').textContent).toContain('projectOverview.conflict');
  getPlan.mockResolvedValue(response({ data: { plan: { ...empty, goal: 'Another device', revision: 2 } } }));
  fireEvent.click(screen.getByRole('button', { name: 'projectOverview.reload' }));
  await screen.findByDisplayValue('Another device');
});
