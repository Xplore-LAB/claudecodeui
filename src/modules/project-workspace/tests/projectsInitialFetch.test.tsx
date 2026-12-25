import assert from 'node:assert/strict';

import { StrictMode } from 'react';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { Project } from '@/shared/types';

/**
 * Regression guard for the sidebar's loading screen appearing twice per refresh.
 *
 * The mount effect used to depend only on `fetchProjects`, so StrictMode's
 * double-invoked effects issued two `/api/projects` requests. Each one makes the
 * server re-scan every provider transcript and re-broadcast `loading_progress`
 * from zero, so the sidebar replayed its whole progress bar a second time.
 */

const projectsResponse = vi.fn();
const recentConversationsResponse = vi.fn();
const sessionDetailsResponse = vi.fn();
const lastSessionStorageKey = 'last-opened-test-account';

vi.mock('@/shared/api', () => ({
  api: {
    projects: () => projectsResponse(),
    recentConversations: (...args: unknown[]) => recentConversationsResponse(...args),
    projectTaskmaster: () => Promise.resolve({ ok: false }),
    sessionDetails: (...args: unknown[]) => sessionDetailsResponse(...args),
    projectSessions: () => Promise.resolve({ ok: false }),
  },
}));

const buildProject = (): Project => ({
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'Repo',
  isStarred: false,
  sessions: [],
  sessionMeta: { hasMore: false, total: 0 },
});

type ServerEventListener = (event: { kind: string }) => void;

const listeners = new Set<ServerEventListener>();

const renderProjectsState = async (
  wrapper?: (props: { children: ReactNode }) => ReactNode,
  initialSessionId?: string,
  storageKey = lastSessionStorageKey,
) => {
  const { useProjectsState } = await import(
    '@/modules/project-workspace/hooks/useProjectsState'
  );

  const navigate = vi.fn();
  const rendered = renderHook(
    ({ sessionId }: { sessionId: string | undefined }) =>
      useProjectsState({
        sessionId,
        lastSessionStorageKey: storageKey,
        navigate,
        subscribe: (listener: ServerEventListener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        isMobile: false,
        isSessionProcessing: () => false,
      }),
    { initialProps: { sessionId: initialSessionId }, wrapper },
  );
  return { ...rendered, navigate };
};

beforeEach(() => {
  localStorage.clear();
  projectsResponse.mockReset();
  projectsResponse.mockResolvedValue({
    ok: true,
    json: async () => [buildProject()],
  });
  recentConversationsResponse.mockReset();
  recentConversationsResponse.mockResolvedValue(Response.json({ data: { conversations: [] } }));
  sessionDetailsResponse.mockReset();
  sessionDetailsResponse.mockResolvedValue({ ok: false });
  listeners.clear();
});

afterEach(() => {
  vi.resetModules();
});

test('the mount fetch runs once even when StrictMode remounts the tree', async () => {
  const { result } = await renderProjectsState(({ children }) => (
    <StrictMode>{children}</StrictMode>
  ));

  await waitFor(() => {
    assert.equal(result.current.isLoadingProjects, false);
  });

  assert.equal(projectsResponse.mock.calls.length, 1);
  assert.equal(result.current.projects.length, 1);
});

test('an explicit refresh still reaches the server after the mount fetch', async () => {
  const { result } = await renderProjectsState(({ children }) => (
    <StrictMode>{children}</StrictMode>
  ));

  await waitFor(() => {
    assert.equal(result.current.isLoadingProjects, false);
  });

  await result.current.refreshProjectsSilently();

  assert.equal(projectsResponse.mock.calls.length, 2);
});

test('opening home restores the most recently active session once and opens its chat', async () => {
  localStorage.setItem('activeTab', 'terminal');
  recentConversationsResponse.mockImplementation(async () => Response.json({
    data: { conversations: [{ sessionId: 'latest' }, { sessionId: 'older' }] },
  }));
  const { navigate, rerender, result } = await renderProjectsState(({ children }) => (
    <StrictMode>{children}</StrictMode>
  ));

  await waitFor(() => assert.deepEqual(navigate.mock.calls, [['/session/latest', { replace: true }]]));
  assert.equal(result.current.activeTab, 'chat');
  assert.deepEqual(recentConversationsResponse.mock.calls[0][0], { limit: 1 });
  rerender({ sessionId: 'latest' });
  act(() => { result.current.handleProjectSelect(buildProject()); });
  rerender({ sessionId: undefined });
  assert.equal(result.current.activeTab, 'overview');
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('a session link skips startup restore even after the user returns to a project overview', async () => {
  const { navigate, rerender, result } = await renderProjectsState(undefined, 'linked');
  await waitFor(() => assert.equal(result.current.isLoadingProjects, false));
  assert.equal(result.current.activeTab, 'chat');
  act(() => { result.current.handleProjectSelect(buildProject()); });
  rerender({ sessionId: undefined });
  assert.equal(result.current.activeTab, 'overview');
  assert.deepEqual(navigate.mock.calls, [['/']]);
  assert.equal(recentConversationsResponse.mock.calls.length, 0);
});

test('a late recent-session response cannot replace a new session the user opened', async () => {
  let resolveRecent!: (response: Response) => void;
  recentConversationsResponse.mockImplementation(() => new Promise<Response>((resolve) => {
    resolveRecent = resolve;
  }));
  const { navigate, result } = await renderProjectsState();
  await waitFor(() => assert.equal(recentConversationsResponse.mock.calls.length, 1));

  act(() => { result.current.handleNewSession(buildProject()); });
  await act(async () => {
    resolveRecent(Response.json({ data: { conversations: [{ sessionId: 'latest' }] } }));
  });
  assert.deepEqual(navigate.mock.calls, [['/']]);
  assert.equal(result.current.activeTab, 'chat');
  assert.equal(result.current.selectedSession, null);
});

test('opening home without recent sessions keeps the current workspace landing view', async () => {
  const { navigate, result } = await renderProjectsState();
  await waitFor(() => assert.equal(result.current.isLoadingProjects, false));
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
  assert.equal(navigate.mock.calls.length, 0);
  assert.equal(result.current.activeTab, 'overview');
});

test('a session opened from a deep link takes precedence over recent activity on the next launch', async () => {
  sessionDetailsResponse.mockImplementation(async (sessionId: string) => Response.json({
    data: { sessionId, canRestoreInWorkspace: true, project: { projectId: 'project-1' } },
  }));
  recentConversationsResponse.mockImplementation(async () => Response.json({
    data: { conversations: [{ sessionId: 'latest' }] },
  }));
  const opened = await renderProjectsState(undefined, 'older');
  await waitFor(() => assert.equal(opened.result.current.selectedSession?.id, 'older'));
  assert.equal(localStorage.getItem(lastSessionStorageKey), 'older');
  opened.unmount();

  const reopened = await renderProjectsState();
  await waitFor(() => assert.deepEqual(reopened.navigate.mock.calls, [['/session/older', { replace: true }]]));
  assert.equal(recentConversationsResponse.mock.calls.length, 0);
  reopened.unmount();

  const otherAccount = await renderProjectsState(undefined, undefined, 'other-account');
  await waitFor(() => assert.deepEqual(otherAccount.navigate.mock.calls, [['/session/latest', { replace: true }]]));
});

test('selecting a sidebar session remembers it, and viewing an archived row preserves the remembered session', async () => {
  const { result } = await renderProjectsState();
  await waitFor(() => assert.equal(result.current.isLoadingProjects, false));
  act(() => { result.current.handleSessionSelect({ id: 'opened' }); });
  act(() => { result.current.handleSessionSelect({ id: 'archived', isArchived: true }); });
  assert.equal(localStorage.getItem(lastSessionStorageKey), 'opened');
});

test('archiving the open Codex conversation returns to the project overview', async () => {
  const session = { id: 'current', __provider: 'codex' as const };
  projectsResponse.mockResolvedValue(Response.json([{
    ...buildProject(), sessions: [session], sessionMeta: { hasMore: false, total: 1 },
  }]));
  const { navigate, rerender, result } = await renderProjectsState(undefined, session.id);
  await waitFor(() => assert.equal(result.current.selectedSession?.id, session.id));
  assert.equal(result.current.activeTab, 'chat');

  act(() => { result.current.sidebarSharedProps.onSessionDelete(session.id); });
  assert.deepEqual(navigate.mock.calls, [['/']]);
  rerender({ sessionId: undefined });

  assert.equal(result.current.activeTab, 'overview');
  assert.equal(result.current.selectedProject?.projectId, 'project-1');
  assert.equal(result.current.selectedSession, null);
  assert.deepEqual(result.current.overviewProject?.sessions, []);
  assert.equal(result.current.newSessionTrigger, 0);
});

test('an archive response leaves a conversation opened while the request was pending in view', async () => {
  const { navigate, rerender, result } = await renderProjectsState();
  await waitFor(() => assert.equal(result.current.isLoadingProjects, false));
  const project = result.current.projects[0];
  act(() => { result.current.handleSessionSelect({ id: 'archiving' }, project); });
  rerender({ sessionId: 'archiving' });
  const onArchiveComplete = result.current.sidebarSharedProps.onSessionDelete;

  act(() => { result.current.handleSessionSelect({ id: 'other' }, project); });
  rerender({ sessionId: 'other' });
  navigate.mockClear();
  act(() => { onArchiveComplete('archiving'); });

  assert.equal(result.current.activeTab, 'chat');
  assert.equal(result.current.selectedSession?.id, 'other');
  assert.equal(navigate.mock.calls.length, 0);
});

test('a newly established session becomes the remembered session', async () => {
  const { result } = await renderProjectsState();
  await waitFor(() => assert.equal(result.current.isLoadingProjects, false));
  act(() => {
    result.current.registerOptimisticSession({
      sessionId: 'created',
      provider: 'codex',
      project: buildProject(),
    });
  });
  assert.equal(localStorage.getItem(lastSessionStorageKey), 'created');
});

test('the recent list is used when the last opened session is outside the active workspace', async () => {
  localStorage.setItem(lastSessionStorageKey, 'archived');
  sessionDetailsResponse.mockImplementation(async () => Response.json({
    data: { sessionId: 'archived', canRestoreInWorkspace: false },
  }));
  recentConversationsResponse.mockImplementation(async () => Response.json({
    data: { conversations: [{ sessionId: 'latest' }] },
  }));
  const { navigate } = await renderProjectsState();
  await waitFor(() => assert.deepEqual(navigate.mock.calls, [['/session/latest', { replace: true }]]));
});
