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
