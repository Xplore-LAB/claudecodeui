import assert from 'node:assert/strict';

import { act, renderHook, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { beforeEach, test, vi } from 'vitest';

import type { Project, RecentConversationListItem } from '@/shared/types';

/**
 * The Conversations list keeps its own copy of each session's title and activity.
 * A session renamed from the workspace header
 * is patched straight into `projects`, so the list has to fold that title in
 * itself, or the highlighted row would keep the old name beside the new header.
 */

const recentConversationsResponse = vi.fn();

vi.mock('@/shared/api', () => ({
  api: {
    searchConversationsUrl: (query: string) => '/search?q=' + encodeURIComponent(query),
    recentConversations: (options: unknown) => recentConversationsResponse(options),
    archivedProjects: () => Promise.resolve({ ok: true, json: async () => ({ data: { projects: [] } }) }),
    getArchivedSessions: () => Promise.resolve({ ok: true, json: async () => ({ data: { sessions: [] } }) }),
  },
}));

const { useSidebarController } = await import('@/modules/sidebar/hooks/useSidebarController');

const t = ((key: string) => key) as unknown as TFunction;

const conversation = (sessionId: string, sessionTitle: string): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'repo',
  sessionTitle,
  lastActivity: '2026-09-22T09:30:00.000Z',
});

const buildProject = (summaries: Record<string, string>): Project => ({
  projectId: 'project-1',
  path: '/repo',
  fullPath: '/repo',
  displayName: 'repo',
  isStarred: false,
  sessions: Object.entries(summaries).map(([id, summary]) => ({ id, summary, __provider: 'claude' as const })),
  sessionMeta: { hasMore: false, total: Object.keys(summaries).length },
});

const renderController = (initialProjects: Project[]) => renderHook(
  ({ projects }: { projects: Project[] }) => useSidebarController({
    projects,
    selectedProject: null,
    selectedSession: null,
    activeSessions: new Set<string>(),
    backgroundSessionIds: new Set<string>(),
    isLoading: false,
    isMobile: false,
    t,
    onRefresh: vi.fn(),
    onProjectSelect: vi.fn(),
    onSessionSelect: vi.fn(),
    setCurrentProject: vi.fn(),
    setSidebarVisible: vi.fn(),
    sidebarVisible: true,
  }),
  { initialProps: { projects: initialProjects } },
);

const openConversationsTab = async (initialProjects: Project[]) => {
  const rendered = renderController(initialProjects);
  act(() => {
    rendered.result.current.setSearchMode('conversations');
  });
  await waitFor(() => {
    assert.equal(rendered.result.current.recentConversations.length, 2);
  });
  return rendered;
};

beforeEach(() => {
  localStorage.clear();
  recentConversationsResponse.mockReset();
  recentConversationsResponse.mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        conversations: [conversation('session-1', 'Original title'), conversation('session-2', 'session-2')],
        total: 2,
        hasMore: false,
      },
    }),
  });
});

test('project filters apply on the same render as the edit', () => {
  const { result } = renderController([buildProject({})]);
  act(() => result.current.setSearchFilter('not-in-the-list'));
  assert.equal(result.current.filteredProjects.length, 0);
  act(() => result.current.setSearchFilter('REP'));
  assert.equal(result.current.filteredProjects.length, 1);
});

test('local title hits precede the remote scan and survive a late or failed response', async () => {
  const { result } = await openConversationsTab([buildProject({ 'session-3': 'Original from project' })]);
  const streams: EventTarget[] = [];
  const close = vi.fn();
  vi.stubGlobal('EventSource', class extends EventTarget {
    close = close;
    constructor() { super(); streams.push(this); }
  });
  vi.useFakeTimers();
  try {
    const ids = () => result.current.conversationResults?.titleResults.map(row => row.sessionId);
    const titles = () => new MessageEvent('title-results', { data: JSON.stringify({ titleResults: [
      conversation('session-1', 'Original title'), conversation('session-4', 'Original remote'),
    ] }) });
    act(() => result.current.setSearchFilter('ORI'));
    act(() => result.current.setSearchFilter('original'));
    assert.deepEqual(ids(), ['session-1', 'session-3']);
    assert.equal(streams.length, 0);
    act(() => { vi.advanceTimersByTime(200); });
    assert.equal(streams.length, 1);
    act(() => { streams[0].dispatchEvent(titles()); });
    assert.deepEqual(ids(), ['session-1', 'session-3', 'session-4']);
    act(() => result.current.setSearchFilter('from project'));
    assert.equal(close.mock.calls.length, 1);
    act(() => { streams[0].dispatchEvent(titles()); vi.advanceTimersByTime(200); });
    act(() => { streams[1].dispatchEvent(new Event('error')); });
    assert.deepEqual(ids(), ['session-3']);
    assert.equal(result.current.isSearching, false);
    act(() => result.current.setSearchFilter(''));
    assert.equal(result.current.conversationResults, null);
    assert.equal(recentConversationsResponse.mock.calls.length, 1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test('a broad query ranks prefix hits first and bounds the initial title list', async () => {
  const sessions = Object.fromEntries(Array.from({ length: 180 }, (_, i) => ['s' + i, 'a very broad query ' + i]));
  const { result } = await openConversationsTab([buildProject({ ...sessions, last: 'Broad  query' })]);
  act(() => result.current.setSearchFilter('broad query'));
  assert.equal(result.current.conversationResults?.titleResults[0].sessionId, 'last');
  assert.equal(result.current.conversationResults?.titleResults.length, 50);
  act(() => result.current.setSearchFilter(''));
});

test('a title renamed in `projects` lands on the matching conversation row', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);

  rerender({ projects: [buildProject({ 'session-1': 'Renamed from header', 'session-2': '' })] });

  assert.deepEqual(
    result.current.recentConversations.map((row) => row.sessionTitle),
    ['Renamed from header', 'session-2'],
  );
  // No refetch was needed for the row to catch up.
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('rows keep their identity, and an unnamed session keeps its id, when nothing was renamed', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-1': 'Original title', 'session-2': '' })]);
  const rowsBefore = result.current.recentConversations;

  rerender({ projects: [buildProject({ 'session-1': 'Original title', 'session-2': '' })] });

  assert.equal(result.current.recentConversations, rowsBefore);
});

test('a live update promotes an existing conversation without refetching or selecting it', async () => {
  const { result, rerender } = await openConversationsTab([buildProject({ 'session-2': '' })]);
  const lastActivity = '2026-09-22T10:00:00.000Z';
  const project = buildProject({});
  project.sessions = [
    { id: 'session-1', lastActivity: '2026-09-22T08:00:00.000Z' },
    { id: 'session-2', lastActivity, recentTopic: 'Still working' },
  ];
  rerender({ projects: [project] });
  assert.deepEqual(result.current.recentConversations.map((row) => [row.sessionId, row.lastActivity]), [
    ['session-2', lastActivity],
    ['session-1', '2026-09-22T09:30:00.000Z'],
  ]);
  assert.equal(result.current.recentConversations[0].recentTopic, 'Still working');
  assert.equal(recentConversationsResponse.mock.calls.length, 1);
});

test('a newly active conversation outside the loaded pages joins the feed with correct pagination', async () => {
  const rows = Array.from({ length: 125 }, (_, i) => conversation('s' + i, 'session ' + i));
  recentConversationsResponse.mockImplementation(({ offset, limit }) => ({
    ok: true,
    json: async () => ({
      data: { conversations: rows.slice(offset, offset + limit), total: rows.length, hasMore: offset + limit < rows.length },
    }),
  }));
  const { result, rerender } = renderController([buildProject({})]);
  act(() => result.current.setSearchMode('conversations'));
  await waitFor(() => assert.equal(result.current.recentConversations.length, 40));
  for (const expected of [80, 120]) {
    act(() => result.current.loadMoreRecentConversations());
    await waitFor(() => assert.equal(result.current.recentConversations.length, expected));
  }
  const lastActivity = '2026-09-22T10:00:00.000Z';
  rows.unshift({ ...conversation('new', 'new session'), lastActivity });
  const project = buildProject({});
  project.sessions = [{ id: 'new', lastActivity }];
  rerender({ projects: [project] });
  await waitFor(() => assert.equal(result.current.recentConversations[0].sessionId, 'new'));
  assert.equal(result.current.recentConversationsTotal, 126);
  assert.equal(result.current.recentConversations.at(-1)?.sessionId, 's119');
  act(() => result.current.loadMoreRecentConversations());
  await waitFor(() => assert.equal(result.current.recentConversationsHasMore, false));
  assert.deepEqual(result.current.recentConversations, rows);
});

test('an initially empty feed picks up its first session and stops fetching when closed', async () => {
  recentConversationsResponse.mockResolvedValueOnce({ ok: true, json: async () => ({ data: { conversations: [] } }) });
  const { result, rerender } = renderController([]);
  await act(async () => result.current.setSearchMode('conversations'));
  assert.equal(result.current.recentConversations.length, 0);
  const project = buildProject({});
  project.sessions = [{ id: 'session-1', lastActivity: '2026-09-22T09:30:00.000Z' }];
  rerender({ projects: [project] });
  await waitFor(() => assert.equal(result.current.recentConversations[0]?.sessionId, 'session-1'));
  act(() => result.current.setSearchMode('projects'));
  rerender({ projects: [{ ...project, sessions: [{ id: 's3', lastActivity: '2026-09-22T12:00:00.000Z' }] }] });
  assert.equal(recentConversationsResponse.mock.calls.length, 2);
});

test('switching tabs and refreshing retain all loaded pages beyond the API page size', async () => {
  const rows = Array.from({ length: 125 }, (_, i) => conversation('s' + i, 'session ' + i));
  recentConversationsResponse.mockImplementation(({ offset, limit }) => ({
    ok: true,
    json: async () => ({
      data: { conversations: rows.slice(offset, offset + limit), total: rows.length, hasMore: offset + limit < rows.length },
    }),
  }));
  const { result } = renderController([]);
  await act(async () => result.current.setSearchMode('conversations'));
  await act(async () => result.current.loadMoreRecentConversations());
  await act(async () => result.current.loadMoreRecentConversations());
  assert.equal(result.current.recentConversations.length, 120);
  await act(async () => result.current.setSearchMode('running'));
  rows.unshift(conversation('new', 'new session'));
  await act(async () => result.current.setSearchMode('conversations'));
  assert.deepEqual(result.current.recentConversations, rows.slice(0, 120));
  assert.deepEqual(recentConversationsResponse.mock.calls.slice(-2), [
    [{ limit: 100, offset: 0 }], [{ limit: 20, offset: 100 }],
  ]);
  await act(async () => result.current.refreshProjects());
  assert.deepEqual(result.current.recentConversations, rows.slice(0, 120));
  await act(async () => result.current.loadMoreRecentConversations());
  assert.deepEqual(result.current.recentConversations, rows);
});

test('an older project snapshot cannot wipe a newer topic, but a current reset can', async () => {
  const item = { ...conversation('session-1', 'Session'), recentTopic: 'Checked the new layout' };
  recentConversationsResponse.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ data: { conversations: [item, conversation('session-2', 'Second')], total: 2, hasMore: false } }),
  });
  const project = buildProject({});
  project.sessions = [{ id: 'session-1', recentTopic: null, lastActivity: '2026-09-22T09:25:00.000Z' }];
  const { result, rerender } = await openConversationsTab([project]);
  assert.equal(result.current.recentConversations[0].recentTopic, item.recentTopic);
  rerender({ projects: [{ ...project, sessions: [{ id: 'session-1', recentTopic: null, lastActivity: item.lastActivity! }] }] });
  assert.equal(result.current.recentConversations[0].recentTopic, null);
});
