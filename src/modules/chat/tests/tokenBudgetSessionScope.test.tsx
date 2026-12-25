import assert from 'node:assert/strict';

import { renderHook } from '@testing-library/react';
import { test, vi } from 'vitest';

import { useChatRealtimeHandlers } from '@/modules/chat/hooks/useChatRealtimeHandlers';
import type { ServerEvent, ProjectSession } from '@/shared/types';
import type { SessionStore } from '@/modules/chat/hooks/useSessionStore';

/**
 * Several sessions can stream at once, and the server stamps every
 * `token_budget` status event with its session id. The composer counter shows
 * the viewed session's context, so a budget from another running session must
 * not overwrite it — that is what made the number drop and jump around while a
 * response was generating.
 */

const renderHandlers = () => {
  let listener: ((event: ServerEvent) => void) | null = null;
  const budgets: Array<Record<string, unknown> | null> = [];
  const store = {
    updateStreaming: vi.fn(),
    finalizeStreaming: vi.fn(),
    appendRealtime: vi.fn(),
    getMessages: () => [],
  };

  renderHook(() => useChatRealtimeHandlers({
    isActive: true,
    subscribe: (fn) => {
      listener = fn;
      return () => { listener = null; };
    },
    provider: 'claude',
    selectedSession: { id: 'viewed-session' } as ProjectSession,
    currentSessionId: 'viewed-session',
    setTokenBudget: (budget) => budgets.push(budget),
    pendingPermissionRequests: [],
    setPendingPermissionRequests: () => {},
    lastSeqRef: { current: new Map() },
    statusCheckSentAtRef: { current: new Map() },
    requestLatestMessages: async () => {},
    sessionStore: store as unknown as SessionStore,
  }));

  const dispatch = (event: ServerEvent) => listener?.(event);
  return { budgets, dispatch, store };
};

const budgetEvent = (sessionId: string): ServerEvent => ({
  kind: 'status',
  text: 'token_budget',
  sessionId,
  tokenBudget: { used: 1234, total: 160000 },
} as unknown as ServerEvent);

test('adopts token budgets stamped with the viewed session', () => {
  const { budgets, dispatch } = renderHandlers();

  dispatch(budgetEvent('viewed-session'));

  assert.equal(budgets.length, 1);
  assert.deepEqual(budgets[0], { used: 1234, total: 160000 });
});

test('ignores token budgets from other running sessions', () => {
  const { budgets, dispatch } = renderHandlers();

  dispatch(budgetEvent('some-other-session'));

  assert.equal(budgets.length, 0);
});

test('combines an AGY background reply across chunks and keeps another session separate', () => {
  const { dispatch, store } = renderHandlers();

  dispatch({ kind: 'stream_delta', sessionId: 'agy-session', provider: 'acp', content: '*(注：' });
  dispatch({ kind: 'stream_delta', sessionId: 'viewed-session', provider: 'claude', content: 'Other ' });
  dispatch({ kind: 'stream_delta', sessionId: 'agy-session', provider: 'acp', content: '`/path' });
  dispatch({ kind: 'stream_delta', sessionId: 'agy-session', provider: 'acp', content: '/`。)*' });
  dispatch({ kind: 'stream_end', sessionId: 'agy-session' });
  dispatch({ kind: 'stream_delta', sessionId: 'viewed-session', provider: 'claude', content: 'reply' });
  dispatch({ kind: 'complete', sessionId: 'viewed-session', success: false });

  assert.deepEqual(store.appendRealtime.mock.calls, []);
  assert.deepEqual(store.updateStreaming.mock.calls, [
    ['agy-session', '*(注：`/path/`。)*', 'acp'],
    ['viewed-session', 'Other reply', 'claude'],
  ]);
  assert.deepEqual(store.finalizeStreaming.mock.calls, [['agy-session'], ['viewed-session']]);
});
