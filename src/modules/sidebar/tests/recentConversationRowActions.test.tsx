import assert from 'node:assert/strict';

import { render } from '@testing-library/react';
import React from 'react';
import { beforeEach, test, vi } from 'vitest';

import * as sessionProtection from '@/shared/context/SessionProtectionContext';
import type { ActiveSidebarRename, RecentConversationListItem, SessionRowActions, SidebarProjectListProps } from '@/shared/types';

/**
 * The Conversations list renders the same controls as the Projects list, from
 * the same component. These tests assert what the row resolves for it — which
 * session, which project, and the two states that change the row's appearance —
 * by capturing the props of a stubbed SessionOptions, the way
 * sidebarRowProps.test.tsx captures the row props.
 */

const recordedOptionsProps: Record<string, unknown>[] = [];

vi.mock('@/modules/sidebar/SessionOptions', () => ({
  default: (props: Record<string, unknown>) => {
    recordedOptionsProps.push(props);
    return null;
  },
}));

const { default: SidebarRecentConversations } = await import('@/modules/sidebar/SidebarRecentConversations');

const t = ((key: string) => key) as unknown as SidebarProjectListProps['t'];
const NOW = new Date('2026-08-21T10:00:00.000Z');
const noop = () => {};

const conversation = (
  sessionId: string,
  overrides: Partial<RecentConversationListItem> = {},
): RecentConversationListItem => ({
  sessionId,
  provider: 'claude',
  projectId: 'project-1',
  projectDisplayName: 'project one',
  sessionTitle: `title of ${sessionId}`,
  lastActivity: '2026-08-21T09:30:00.000Z',
  ...overrides,
});

const makeActions = (overrides: Partial<SessionRowActions> = {}): SessionRowActions => ({
  activeRename: null,
  activeSessions: new Set<string>(),
  backgroundSessionIds: new Set<string>(),
  attentionSessionIds: new Set<string>(),
  onRenameDraftChange: noop,
  onStartEditingSession: noop,
  onCancelEditingSession: noop,
  onSaveEditingSession: noop,
  onDeleteSession: noop,
  ...overrides,
});

const renderList = (
  conversations: RecentConversationListItem[],
  sessionActions: SessionRowActions,
) => render(
  <SidebarRecentConversations
    conversations={conversations}
    total={conversations.length}
    hasMore={false}
    isLoading={false}
    isLoadingMore={false}
    hasError={false}
    selectedSession={null}
    currentTime={NOW}
    sessionActions={sessionActions}
    onConversationSelect={noop}
    onLoadMore={noop}
    onRetry={noop}
    t={t}
  />,
);

beforeEach(() => {
  recordedOptionsProps.length = 0;
});

test('every conversation row gets the shared session controls', () => {
  renderList([conversation('s1'), conversation('s2')], makeActions());

  assert.equal(recordedOptionsProps.length, 2);
  assert.equal(recordedOptionsProps[0].sessionId, 's1');
  assert.equal(recordedOptionsProps[0].sessionName, 'title of s1');
  assert.equal(recordedOptionsProps[0].provider, 'claude');
  assert.equal(recordedOptionsProps[0].projectId, 'project-1');
});

test('client guidance titles use the real topic and show the project category', () => {
  const { getByText, queryByText } = renderList([
    conversation('s1', {
      projectDisplayName: 'xpert-hr',
      sessionTitle: '切换服务器 Chrome 请用户操作',
      recentTopic: '总结最近话题：认领题目并发送 QQ 通知',
    }),
    conversation('s2', {
      projectDisplayName: 'cloudcli',
      sessionTitle: '配置 dsh-ui 可视化回复',
      recentTopic: '用本机模型自动提炼会话近况。',
    }),
  ], makeActions());

  assert.ok(getByText('认领题目并发送 QQ 通知'));
  assert.ok(getByText('recent.categoryTasks'));
  assert.ok(getByText('recent.categoryDevelopment'));
  assert.ok(getByText('recent.untitled'));
  assert.equal(queryByText('配置 dsh-ui 可视化回复'), null);
  assert.equal(queryByText('切换服务器 Chrome 请用户操作'), null);
  assert.equal(queryByText('用本机模型自动提炼会话近况。'), null);
});

test('a current topic preserves the session title and the workspace category', () => {
  const { getByText } = renderList([conversation('s1', {
    projectDisplayName: 'paper_industry_ai',
    sessionTitle: '工业智能体研究',
    recentTopic: '核对部署日志',
  })], makeActions());

  assert.equal(getByText('工业智能体研究').previousElementSibling?.textContent, 'recent.categoryResearch');
  assert.ok(getByText('核对部署日志'));
  assert.ok(getByText('recent.categoryResearch'));
  assert.equal(recordedOptionsProps[0].sessionName, '工业智能体研究');
});

test('a conversation with no known project still renders, and says so', () => {
  renderList([conversation('s1', { projectId: null })], makeActions());

  // SessionOptions withholds rename on a null projectId rather than guessing one.
  assert.equal(recordedOptionsProps.length, 1);
  assert.equal(recordedOptionsProps[0].projectId, null);
});

test('the rename open elsewhere does not put this row into editing', () => {
  const activeRename: ActiveSidebarRename = {
    target: 'session',
    id: 's2',
    projectId: 'project-1',
    draft: 'a new name',
  };
  renderList([conversation('s1'), conversation('s2')], makeActions({ activeRename }));

  assert.equal(recordedOptionsProps[0].isEditing, false);
  assert.equal(recordedOptionsProps[0].renameDraft, '');
  assert.equal(recordedOptionsProps[1].isEditing, true);
  assert.equal(recordedOptionsProps[1].renameDraft, 'a new name');
});

test('a project rename never puts a session row into editing', () => {
  const activeRename: ActiveSidebarRename = { target: 'project', id: 's1', draft: 'x' };
  renderList([conversation('s1')], makeActions({ activeRename }));

  assert.equal(recordedOptionsProps[0].isEditing, false);
});

test('a running session keeps its timestamp next to an accessible progress indicator', () => {
  const { container } = renderList(
    [conversation('s1'), conversation('s2')],
    makeActions({ activeSessions: new Set(['s1']) }),
  );

  assert.equal(recordedOptionsProps[0].isProcessing, true);
  assert.equal(recordedOptionsProps[1].isProcessing, false);
  const rows = container.querySelectorAll('[data-testid="recent-conversation-row"]');
  assert.ok(rows[0].lastElementChild?.querySelector('[role="status"][aria-label="tooltips.processingSessionIndicator"]'));
  assert.equal(rows[1].querySelector('[role="status"]'), null);
  assert.equal(container.querySelectorAll('time').length, 2);
});

test('a session with only background work running gets the purple dot, not the spinner, and is not processing', () => {
  // Its turn has ended: the row's destructive actions stay available and
  // nothing spins, but the session still counts as running and says so.
  const { container } = renderList(
    [conversation('s1'), conversation('s2')],
    makeActions({ activeSessions: new Set(['s1']), backgroundSessionIds: new Set(['s1']) }),
  );

  assert.equal(recordedOptionsProps[0].isProcessing, false);
  assert.equal(container.querySelector('[aria-label="tooltips.processingSessionIndicator"]'), null);
  const dots = container.querySelectorAll('[role="status"].bg-purple-500');
  assert.equal(dots.length, 1);
  assert.equal(dots[0].getAttribute('aria-label'), 'tooltips.backgroundWorkIndicator');
  assert.equal(container.querySelectorAll('time').length, 2, 'background work does not replace the activity time');
});

test('a session needing attention gets the amber dot', () => {
  const { container } = renderList(
    [conversation('s1'), conversation('s2')],
    makeActions({ attentionSessionIds: new Set(['s2']) }),
  );

  const dots = container.querySelectorAll('[role="status"].bg-amber-500');
  assert.equal(dots.length, 1);
  assert.equal(container.querySelector('[aria-label="tooltips.processingSessionIndicator"]'), null);
  const rows = container.querySelectorAll('[data-testid="recent-conversation-row"]');
  assert.equal(rows.length, 2);
});

test('Codex keeps previous progress visible alongside the running status', () => {
  const { getByText, getByRole, queryByText } = renderList([
    conversation('live', { provider: 'codex', sessionTitle: '实验设计', recentTopic: '已确定对照组，待运行' }),
    conversation('older', { provider: 'codex', sessionTitle: '切换服务器浏览器并请用户操作', recentTopic: '已运行校验' }),
  ], makeActions({ activeSessions: new Set(['live']) }));
  assert.ok(getByText('实验设计').parentElement?.nextElementSibling?.contains(getByRole('status', { name: 'workbench.running' })));
  const progress = getByText('已确定对照组，待运行').closest('.recent-topic');
  assert.ok(progress?.contains(getByText(/recent.previousTurn/)));
  assert.ok(!progress?.contains(getByRole('status', { name: 'workbench.running' })));
  assert.ok(getByText('recent.untitled').parentElement?.nextElementSibling?.contains(getByText('已运行校验')));
  assert.equal(queryByText('切换服务器浏览器并请用户操作'), null);
});

test('legacy tool markers never appear as recent conversation progress', () => {
  const { getByText, queryByText } = renderList([
    conversation('tool-marker', { provider: 'codex', sessionTitle: '检查夜间消耗', recentTopic: '<tool_call>' }),
  ], makeActions());

  assert.ok(getByText('检查夜间消耗'));
  assert.equal(queryByText('<tool_call>'), null);
});

test('a missing or repeated summary leaves only the title and metadata', () => {
  const { container, getByText } = renderList([
    conversation('empty', { provider: 'codex', recentTopic: null }),
    conversation('repeated', { provider: 'codex', sessionTitle: '核对版本', recentTopic: '近况：核对版本' }),
  ], makeActions());

  assert.ok(getByText('核对版本'));
  assert.equal(container.querySelectorAll('.recent-topic').length, 0);
  assert.equal(container.querySelectorAll('.recent-meta time').length, 2);
});

test('live progress and queue belong only to their active row, even before the first saved summary', () => {
  const progress = '正在验证手机端的触控区域';
  const live = { id: 'live', projectPath: '/project', provider: 'codex', summary: '稳定标题', queued: 2, progress };
  const activity = vi.spyOn(sessionProtection, 'useProjectActivity').mockReturnValue({
    focus: [live, { ...live, id: 'settled', progress: '已经失效的进度', queued: 0 }],
    states: new Map(), busy: new Set(['live']),
  });
  try {
    const { getByText, queryByText } = renderList([
      conversation('live', { provider: 'codex', sessionTitle: '稳定标题' }),
      conversation('settled', { provider: 'codex', recentTopic: '保留完成摘要' }),
    ], makeActions({ activeSessions: new Set(['live']) }));
    const row = getByText('稳定标题').closest('a');
    assert.ok(row?.contains(getByText(progress)));
    assert.ok(row?.contains(getByText('projectOverview.queued')));
    assert.equal(queryByText('已经失效的进度'), null);
    assert.ok(getByText('保留完成摘要'));
  } finally {
    activity.mockRestore();
  }
});
