import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useTerminalTranscriptSync } from '@/modules/chat/hooks/useTerminalTranscriptSync';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('chat activation refreshes terminal history, recovers missed updates, and stops when hidden', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  const { rerender } = renderHook(({ enabled }) => useTerminalTranscriptSync({
    enabled, sessionId: 'terminal-1', refresh,
  }), { initialProps: { enabled: true } });
  await act(async () => {});
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender({ enabled: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
  expect(refresh).toHaveBeenCalledTimes(2);
  rerender({ enabled: true });
  await act(async () => {});
  expect(refresh).toHaveBeenCalledTimes(3);
});

test('background phones make no recovery requests and refresh immediately on return', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const refresh = vi.fn().mockResolvedValue(undefined);
  renderHook(() => useTerminalTranscriptSync({ enabled: true, sessionId: 'terminal-1', refresh }));
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(refresh).not.toHaveBeenCalled();
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test('focus and recovery ticks cannot overlap an in-flight request; failures can retry', async () => {
  let fail: (error: Error) => void = () => {};
  const refresh = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }))
    .mockResolvedValue(undefined);
  renderHook(() => useTerminalTranscriptSync({ enabled: true, sessionId: 'terminal-1', refresh }));
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => { fail(new Error('offline')); });
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(refresh).toHaveBeenCalledTimes(2);
});

test('session changes refresh the newly selected conversation and unmount removes return listeners', async () => {
  const first = vi.fn().mockResolvedValue(undefined);
  const second = vi.fn().mockResolvedValue(undefined);
  const { rerender, unmount } = renderHook(({ sessionId, refresh }) => useTerminalTranscriptSync({
    enabled: true, sessionId, refresh,
  }), { initialProps: { sessionId: 'first', refresh: first } });
  await act(async () => {});
  rerender({ sessionId: 'second', refresh: second });
  await act(async () => {});
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  unmount();
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(second).toHaveBeenCalledTimes(1);
});
