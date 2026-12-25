import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import AcpReplyStatus from '@/modules/chat/composer/AcpReplyStatus';
import TerminalReplyStatus from '@/modules/chat/composer/TerminalReplyStatus';
import { useTerminalActivity } from '@/modules/chat/hooks/useTerminalActivity';
import type { ChatMessage, ServerEvent, TerminalActivity } from '@/shared/types';

const mocks = vi.hoisted(() => ({ get: vi.fn(), listeners: new Set<(event: ServerEvent) => void>() }));
const subscribe = (listener: (event: ServerEvent) => void) => {
  mocks.listeners.add(listener);
  return () => { mocks.listeners.delete(listener); };
};
vi.mock('@/shared/context/WebSocketContext', () => ({ useWebSocket: () => ({ subscribe }) }));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(), api: { terminalActivity: mocks.get },
}));

const activity = (state: TerminalActivity['state'], updatedAt = 1000): TerminalActivity => ({ state, updatedAt, startedAt: 100, submittedAt: null });
const response = (data: TerminalActivity) => ({ ok: true, json: async () => ({ data }) });

beforeAll(async () => { await i18n.loadNamespaces(['chat']); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  mocks.get.mockReset();
  mocks.listeners.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

test('the visible timer ticks through approval and freezes at the observed end of the turn', () => {
  const now = Date.now();
  const serverTime = now - 3_600_000;
  const running: TerminalActivity = { ...activity('running'), serverTime, clockOffsetMs: serverTime - now, startedAt: serverTime - 63_000 };
  const { rerender } = render(<TerminalReplyStatus activity={running} isActive sending={false} />);
  expect(within(screen.getByRole('timer')).getByText('01:03')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(within(screen.getByRole('timer')).getByText('01:04')).toBeTruthy();
  rerender(<TerminalReplyStatus activity={{ ...running, state: 'action_required' }} isActive sending={false} />);
  expect(screen.getByRole('status').textContent).toBe('Needs your confirmation');
  act(() => { vi.advanceTimersByTime(1000); });
  expect(within(screen.getByRole('timer')).getByText('01:05')).toBeTruthy();

  rerender(<TerminalReplyStatus activity={{ ...running, state: 'completed', updatedAt: serverTime + 2000 }} isActive sending={false} />);
  expect(screen.queryByRole('timer')).toBeNull();
  expect(screen.getByText('Total')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(5000); });
  expect(screen.getByText('01:05')).toBeTruthy();
});

test('waiting starts at zero, an authoritative total needs no visible start, and unknown timing is omitted', () => {
  const { rerender } = render(<TerminalReplyStatus activity={{ ...activity('awaiting'), startedAt: Date.now() + 500 }} isActive sending={false} />);
  expect(within(screen.getByRole('timer')).getByText('Waiting')).toBeTruthy();
  expect(within(screen.getByRole('timer')).getByText('00:00')).toBeTruthy();
  rerender(<TerminalReplyStatus activity={{ ...activity('completed'), startedAt: null, durationMs: 3_723_000 }} isActive sending={false} />);
  expect(screen.getByText('01:02:03')).toBeTruthy();
  rerender(<TerminalReplyStatus activity={{ ...activity('completed'), startedAt: null }} isActive sending={false} />);
  expect(screen.getByRole('status').textContent).toBe('Reply complete');
  expect(screen.queryByText('Total')).toBeNull();
});

test('restores a running turn on mount and stops at explicit completion, refreshing the final transcript', async () => {
  mocks.get.mockResolvedValue(response(activity('running')));
  const settled = vi.fn();
  const { result } = renderHook(() => useTerminalActivity('first', true, settled));
  await act(async () => {});
  expect(result.current.activity.state).toBe('running');
  mocks.get.mockResolvedValue(response(activity('completed', 2000)));
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(result.current.activity.state).toBe('completed');
  expect(settled).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(settled).toHaveBeenCalledTimes(1);
});

test('late replies cannot overwrite a newly selected conversation', async () => {
  let resolveFirst: (value: ReturnType<typeof response>) => void = () => {};
  mocks.get.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
    .mockResolvedValue(response(activity('completed')));
  const { result, rerender } = renderHook(({ session }) => useTerminalActivity(session, true, vi.fn()), { initialProps: { session: 'first' } });
  rerender({ session: 'second' });
  await act(async () => {});
  expect(result.current.activity.state).toBe('completed');
  await act(async () => { resolveFirst(response(activity('running'))); });
  expect(result.current.activity.state).toBe('completed');
});

test('background tabs pause polling; reconnect restores state rather than claiming completion', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  mocks.get.mockResolvedValue(response(activity('running')));
  const { result } = renderHook(() => useTerminalActivity('first', true, vi.fn()));
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(mocks.get).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(result.current.activity.state).toBe('running');
  mocks.get.mockRejectedValue(new Error('offline'));
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(result.current.activity.state).toBe('offline');
  mocks.get.mockResolvedValue(response(activity('running')));
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(result.current.activity.state).toBe('running');
});

test('bursts coalesce and a query begun before sending cannot dismiss the new waiting state', async () => {
  let resolveOld: (value: ReturnType<typeof response>) => void = () => {};
  let resolveFresh: (value: ReturnType<typeof response>) => void = () => {};
  mocks.get.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveFresh = resolve; }));
  const { result } = renderHook(() => useTerminalActivity('first', true, vi.fn()));
  const now = Date.now();
  act(() => { result.current.markSubmitted(); });
  expect(result.current.activity.state).toBe('awaiting');
  act(() => { for (let i = 0; i < 10; i++) window.dispatchEvent(new Event('focus')); });
  expect(mocks.get).toHaveBeenCalledTimes(1);
  await act(async () => { resolveOld(response({ ...activity('completed'), serverTime: now + 3_600_000 })); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  expect(result.current.activity).toMatchObject({ state: 'awaiting', startedAt: now, serverTime: now, clockOffsetMs: 0 });
  await act(async () => { resolveFresh(response(activity('running', Date.now()))); });
  expect(result.current.activity.state).toBe('running');
});

test('only the current session update triggers a refresh; inactive panels do not poll', async () => {
  mocks.get.mockResolvedValue(response(activity('running')));
  const { rerender } = renderHook(({ enabled }) => useTerminalActivity('first', enabled, vi.fn()), { initialProps: { enabled: true } });
  await act(async () => {});
  await act(async () => { for (const listener of mocks.listeners) listener({ kind: 'session_upserted', sessionId: 'other' } as ServerEvent); });
  expect(mocks.get).toHaveBeenCalledTimes(1);
  await act(async () => { for (const listener of mocks.listeners) listener({ kind: 'session_upserted', sessionId: 'first' } as ServerEvent); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
  rerender({ enabled: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(mocks.get).toHaveBeenCalledTimes(2);
});

test('ACP shows the turn outcome without a tool summary', () => {
  const user: ChatMessage = { type: 'user', content: 'Continue the work', timestamp: 1000 };
  const tool: ChatMessage = { type: 'assistant', isToolUse: true, toolName: 'Bash',
    toolInput: '{"description":"Check DSH profiles"}', toolStatus: 'completed', timestamp: 5000 };
  const { rerender } = render(<AcpReplyStatus messages={[user, tool]} running={false} isActive />);
  expect(screen.getByRole('status').textContent).toBe('No final reply was received');
  expect(screen.queryByText(/Check DSH profiles/)).toBeNull();
  rerender(<AcpReplyStatus messages={[user, tool, {
    type: 'acp-turn-status', taskNotificationStatus: 'acp_turn_interrupted', timestamp: 5000,
  }]} running={false} isActive />);
  expect(screen.getByRole('status').parentElement?.parentElement?.dataset.replyState).toBe('interrupted');
  expect(screen.queryByText(/Check DSH profiles/)).toBeNull();
});

test('offline terminal shows connection status without an expandable control', () => {
  const { container } = render(<TerminalReplyStatus activity={activity('offline')} provider="codex" isActive sending={false} />);
  expect(screen.getByRole('status').textContent).toMatch(/connection/i);
  expect(container.querySelector('details')).toBeNull();
});

test('the compact terminal preview renders successive native output and keeps the settled result', () => {
  const running = { ...activity('running'), outputPreview: ['• Running npm test', '  └ First test passed'] };
  const { rerender } = render(<TerminalReplyStatus activity={running} isActive sending={false} />);
  expect(screen.getByText('• Running npm test')).toBeTruthy();
  rerender(<TerminalReplyStatus activity={{
    ...running, state: 'completed', outputPreview: ['• Ran npm test', '  └ All tests passed'],
  }} isActive sending={false} />);
  expect(screen.getByText('• Ran npm test')).toBeTruthy();
  expect(screen.queryByText('• Running npm test')).toBeNull();
  expect(screen.queryByRole('timer')).toBeNull();
});
