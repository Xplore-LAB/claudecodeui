import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { useTerminalSessionStatus } from '@/modules/project-workspace/hooks/useTerminalSessionStatus';

const mocks = vi.hoisted(() => ({ details: vi.fn(), wake: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { sessionDetails: mocks.details, terminalPower: mocks.wake } }));
const response = (nativeSessionReady: boolean) => ({
  ok: true, json: async () => ({ data: { terminalActive: true, nativeSessionReady } }),
});
beforeEach(() => { mocks.details.mockReset(); });

test('native readiness comes from the server record rather than a live terminal alone', async () => {
  mocks.details.mockResolvedValue(response(false));
  const { result } = renderHook(() => useTerminalSessionStatus('pending'));
  await waitFor(() => expect(result.current).toMatchObject({ terminalOwned: true, nativeSessionReady: false }));
});

test('a bootstrap acknowledgement rechecks ownership immediately', async () => {
  mocks.details.mockResolvedValueOnce({ ok: true, json: async () => ({ data: { terminalActive: false, nativeSessionReady: false } }) });
  mocks.details.mockResolvedValue(response(false));
  const { result } = renderHook(() => useTerminalSessionStatus('starting'));
  await waitFor(() => expect(result.current.nativeSessionReady).toBe(false));
  expect(result.current.terminalOwned).toBe(false);
  act(() => result.current.refresh());
  await waitFor(() => expect(result.current.terminalOwned).toBe(true));
  expect(mocks.details).toHaveBeenCalledTimes(2);
});

test('late native status cannot cross session selections', async () => {
  let finish!: (value: unknown) => void;
  mocks.details.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  mocks.details.mockResolvedValue(response(false));
  const { result, rerender } = renderHook(({ id }) => useTerminalSessionStatus(id), { initialProps: { id: 'old' } });
  rerender({ id: 'new' });
  await waitFor(() => expect(result.current.nativeSessionReady).toBe(false));
  await act(async () => { finish(response(true)); });
  expect(result.current.nativeSessionReady).toBe(false);
});

test('a draft without an ID does not poll another session', () => {
  const { result } = renderHook(() => useTerminalSessionStatus(null));
  expect(result.current.nativeSessionReady).toBeNull();
  expect(mocks.details).not.toHaveBeenCalled();
});

test('only an intentional chat visit resumes a sleeping native session once', async () => {
  mocks.details.mockResolvedValue({ ok: true, json: async () => ({
    data: { sessionId: 'canonical', terminalSleeping: true, terminalActive: false, nativeSessionReady: true },
  }) });
  mocks.wake.mockResolvedValue({ ok: true });
  const { result, rerender } = renderHook(({ chat }) => useTerminalSessionStatus('original', chat), { initialProps: { chat: false } });
  await waitFor(() => expect(result.current.terminalOwned).toBe(true));
  expect(mocks.wake).not.toHaveBeenCalled();
  rerender({ chat: true });
  await waitFor(() => expect(mocks.wake).toHaveBeenCalledWith('canonical', 'wake'));
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(() => expect(mocks.details.mock.calls.length).toBeGreaterThan(2));
  expect(mocks.wake).toHaveBeenCalledTimes(1);
});
