import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { test, vi } from 'vitest';

import ConversationWorkbench from '@/modules/sidebar/ConversationWorkbench';
import type { RecentConversationListItem } from '@/shared/types';

test('the workbench reports live states across projects and opens the selected session', () => {
  const now = new Date('2026-12-02T06:00:00Z');
  const first: RecentConversationListItem = {
    sessionId: 'first', provider: 'codex', projectId: 'work', projectDisplayName: 'xpert-hr',
    sessionTitle: '配置 dsh-ui 可视化回复', recentTopic: '核对题目范围', lastActivity: now.toISOString(),
  };
  const second: RecentConversationListItem = {
    ...first, sessionId: 'second', projectId: 'papers', projectDisplayName: 'paper_industry_ai',
    sessionTitle: '文献阅读', recentTopic: '提取论文结论',
  };
  const onSelect = vi.fn();
  const onLoadMore = vi.fn();
  const { getByRole, getByText } = render(
    <ConversationWorkbench open onOpenChange={() => {}} conversations={[first, second]} total={3}
      activeSessions={new Set(['first'])} attentionSessions={new Set(['second'])} now={now} loading={false}
      loadingMore={false} hasMore hasError={false} onRefresh={() => {}} onLoadMore={onLoadMore} onSelect={onSelect}
      t={((key: string) => key) as TFunction} />,
  );

  assert.ok(getByText('workbench.running'));
  assert.ok(getByText('workbench.updatedActivity'));
  assert.ok(getByText('recent.categoryTasks'));
  assert.ok(getByText('recent.categoryResearch'));
  assert.ok(getByText('核对题目范围'));
  fireEvent.click(getByRole('button', { name: 'recent.untitled' }));
  fireEvent.click(getByRole('button', { name: 'recent.loadMore' }));
  assert.deepEqual(onSelect.mock.calls, [[first]]);
  assert.equal(onLoadMore.mock.calls.length, 1);
});

test('running filter and project search intersect without conflating an unread update with a running task', () => {
  const now = new Date('2026-12-02T06:00:00Z');
  const rows = ['notes', 'drafts', 'lab'].map((name, index): RecentConversationListItem => ({
    sessionId: String(index), provider: 'codex', projectId: name, projectDisplayName: name,
    sessionTitle: '实验任务 ' + name, recentTopic: '检查实验方案 ' + index, lastActivity: now.toISOString(),
  }));
  const onSelect = vi.fn();
  const { getByRole, getByText, queryByText } = render(
    <ConversationWorkbench open onOpenChange={vi.fn()} conversations={rows} total={8}
      activeSessions={new Set(['0', '2'])} attentionSessions={new Set(['1'])} now={now} loading={false}
      loadingMore={false} hasMore hasError={false} onRefresh={vi.fn()} onLoadMore={vi.fn()} onSelect={onSelect}
      t={((key: string) => key) as TFunction} />,
  );
  assert.ok(getByText('workbench.loadedOnly'));
  fireEvent.click(getByRole('button', { name: /workbench.filters.running/ }));
  assert.equal(queryByText('drafts'), null);
  assert.ok(getByText('2 / 8'));
  const search = getByRole('searchbox');
  fireEvent.change(search, { target: { value: 'LAB' } });
  fireEvent.click(getByRole('button', { name: '实验任务 lab' }));
  assert.deepEqual(onSelect.mock.calls, [[rows[2]]]);
  fireEvent.change(search, { target: { value: '检查实验方案 1' } });
  assert.ok(getByText('workbench.noMatches'));
  fireEvent.click(getByRole('button', { name: 'workbench.clear' }));
  assert.ok(getByText('3 / 8'));
});
