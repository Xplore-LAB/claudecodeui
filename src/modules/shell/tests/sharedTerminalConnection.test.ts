import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import type { MutableRefObject } from 'react';

import { useShellConnection } from '@/modules/shell/hooks/useShellConnection';
import { TERMINAL_INIT_DELAY_MS } from '@/shared/constants';
import type { Project, ProjectSession } from '@/shared/types';

vi.mock('@/modules/shell/utils/socket', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getShellWebSocketUrl: () => 'ws://localhost/shell',
}));

class Socket {
  static OPEN = 1;
  static current: Socket;
  static instances: Socket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor() { Socket.current = this; Socket.instances.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
}
const ref = <T,>(current: T): MutableRefObject<T> => ({ current });

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup(socketImplementation: typeof Socket = Socket) {
  vi.useFakeTimers();
  Socket.instances = [];
  vi.stubGlobal('WebSocket', socketImplementation);
  const clear = vi.fn();
  const write = vi.fn();
  const socketRef = ref<WebSocket | null>(null);
  const options = {
    wsRef: socketRef,
    terminalRef: ref({ write, cols: 80, rows: 24 } as unknown as Terminal | null),
    fitAddonRef: ref({ fit: vi.fn() } as unknown as FitAddon | null),
    selectedProjectRef: ref<Project | null>({ projectId: 'demo', displayName: 'Demo', fullPath: '/tmp/demo' }),
    selectedSessionRef: ref<ProjectSession | null>({ id: 'shared-session', __provider: 'codex' }),
    initialCommandRef: ref<string | null>(null),
    isPlainShellRef: ref(false), bypassPermissionsRef: ref(false), isDarkModeRef: ref(false),
    onProcessCompleteRef: ref<((code: number) => void) | null>(null),
    isInitialized: true, autoConnect: true, persistent: true,
    closeSocket: () => { socketRef.current?.close(); socketRef.current = null; },
    clearTerminalScreen: clear,
  };
  const view = renderHook(() => useShellConnection(options));
  const open = () => {
    act(() => { vi.advanceTimersByTime(2000); });
    const socket = Socket.current;
    act(() => { socket.onopen?.(); vi.advanceTimersByTime(TERMINAL_INIT_DELAY_MS); });
    expect(JSON.parse(socket.sent[0])).toMatchObject({ sessionId: options.selectedSessionRef.current?.id, persistent: true, forceRestart: false });
    return socket;
  };
  const message = (socket: Socket, frame: Record<string, unknown>) => act(() => socket.onmessage?.({ data: JSON.stringify(frame) }));
  const output = (socket: Socket, data: string) => message(socket, { type: 'output', data });
  return { view, clear, write, open, message, output, options };
}

test('legacy replay retains the offline screen and ignores stale sockets without restarting the session', () => {
  const { view, clear, write, open, output } = setup();
  const first = open();
  output(first, 'first replay');
  expect(clear).toHaveBeenCalledTimes(1);
  act(() => first.onclose?.());
  expect(clear).toHaveBeenCalledTimes(1);
  expect(view.result.current.isConnected).toBe(false);
  const second = open();
  // Late data from the old socket must never overwrite the selected session.
  output(first, 'stale data');
  expect(write).not.toHaveBeenCalledWith('stale data');
  expect(clear).toHaveBeenCalledTimes(1);
  output(second, 'new replay');
  output(second, 'live data');
  expect(clear).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenLastCalledWith('live data');
  act(() => view.result.current.disconnectFromShell({ suppressAutoConnect: true }));
  expect(clear).toHaveBeenCalledTimes(2);
  act(() => { vi.advanceTimersByTime(5000); });
  expect(Socket.current).toBe(second);
});

test('reconnecting the same terminal asks only for missing output without clearing the screen', () => {
  const { clear, write, open, message } = setup();
  const first = open();
  message(first, { type: 'terminal_replay', streamId: 'stream-1', reset: true });
  message(first, { type: 'output', streamId: 'stream-1', seq: 1, data: 'already displayed' });
  act(() => first.onclose?.());
  const second = open();
  expect(JSON.parse(second.sent[0])).toMatchObject({ streamId: 'stream-1', lastSeq: 1 });
  message(second, { type: 'terminal_replay', streamId: 'stream-1', reset: false });
  message(second, { type: 'output', streamId: 'stream-1', seq: 1, data: 'duplicate' });
  message(second, { type: 'output', streamId: 'stream-1', seq: 2, data: 'missed while offline' });
  expect(clear).toHaveBeenCalledTimes(1);
  expect(write.mock.calls.map(([data]) => data)).toEqual(['already displayed', 'missed while offline']);
  act(() => second.onclose?.());
  const third = open();
  expect(JSON.parse(third.sent[0])).toMatchObject({ streamId: 'stream-1', lastSeq: 2 });
  message(third, { type: 'terminal_replay', streamId: 'stream-1', reset: false });
  expect(clear).toHaveBeenCalledTimes(1);
});

test('a replaced stream resets once and changing sessions never reuses the old output cursor', () => {
  const { clear, write, open, message, options } = setup();
  const first = open();
  message(first, { type: 'terminal_replay', streamId: 'old', reset: true });
  message(first, { type: 'output', streamId: 'old', seq: 50, data: 'old process' });
  act(() => first.onclose?.());
  const second = open();
  message(second, { type: 'terminal_replay', streamId: 'replacement', reset: true });
  expect(clear).toHaveBeenCalledTimes(1);
  message(second, { type: 'output', streamId: 'replacement', seq: 1, data: 'new process' });
  message(second, { type: 'output', streamId: 'replacement', seq: 2, data: 'live' });
  expect(clear).toHaveBeenCalledTimes(2);
  expect(write).toHaveBeenLastCalledWith('live');
  options.selectedSessionRef.current = { id: 'another-session', __provider: 'codex' };
  act(() => second.onclose?.());
  const third = open();
  expect(JSON.parse(third.sent[0])).not.toHaveProperty('streamId');
});

test('a stalled handshake times out without clearing persistent output or accepting late events', () => {
  const { view, clear } = setup();
  act(() => { vi.advanceTimersByTime(1000); });
  const first = Socket.current;
  const lateOpen = first.onopen;
  expect(view.result.current.isConnecting).toBe(true);
  act(() => { vi.advanceTimersByTime(15000); });
  expect(first.readyState).toBe(3);
  expect(view.result.current.isConnecting).toBe(false);
  expect(clear).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(Socket.instances).toHaveLength(2);
  act(() => { lateOpen?.(); });
  expect(view.result.current.isConnected).toBe(false);
  expect(first.sent).toEqual([]);
  act(() => { Socket.current.onopen?.(); vi.advanceTimersByTime(TERMINAL_INIT_DELAY_MS); });
  expect(JSON.parse(Socket.current.sent[0])).toMatchObject({ persistent: true, forceRestart: false });
});

test('synchronous construction failure and an error without close both retry', () => {
  let failed = false;
  class FailingSocket extends Socket {
    constructor() {
      if (!failed) { failed = true; throw new Error('Network unavailable'); }
      super();
    }
  }
  const { view } = setup(FailingSocket);
  act(() => { vi.advanceTimersByTime(1000); });
  expect(Socket.instances).toHaveLength(0);
  expect(view.result.current.isConnecting).toBe(false);
  act(() => { vi.advanceTimersByTime(2000); });
  expect(Socket.instances).toHaveLength(1);
  const first = Socket.current;
  act(() => first.onerror?.());
  expect(first.readyState).toBe(3);
  act(() => { vi.advanceTimersByTime(4000); });
  expect(Socket.instances).toHaveLength(2);
});

test('manual disconnect cancels the handshake timeout and respects suppressed auto connect', () => {
  const { view } = setup();
  act(() => { vi.advanceTimersByTime(1000); });
  act(() => view.result.current.disconnectFromShell({ suppressAutoConnect: true }));
  act(() => { vi.advanceTimersByTime(60000); });
  expect(Socket.instances).toHaveLength(1);
  expect(view.result.current.isConnecting).toBe(false);
});

test('unmount cancels transport timers and ignores a late handshake', () => {
  const { view } = setup();
  act(() => { vi.advanceTimersByTime(1000); });
  const socket = Socket.current;
  view.unmount();
  act(() => { socket.onopen?.(); vi.advanceTimersByTime(60000); });
  expect(Socket.instances).toHaveLength(1);
  expect(socket.sent).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});
