import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { AgentTerminalBootstrap } from '@/modules/shell/AgentTerminalBootstrap';

vi.mock('@/shared/context/ThemeContext', () => ({ useTheme: () => ({ isDarkMode: false }) }));
vi.mock('@/modules/shell/utils/socket', async (original) => ({
  ...(await original<Record<string, unknown>>()), getShellWebSocketUrl: () => 'ws://localhost/shell',
}));

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  constructor() { Socket.all.push(this); }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; this.onclose?.(); }
}

afterEach(() => { cleanup(); Socket.all = []; vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup() {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const ready = vi.fn();
  const error = vi.fn();
  const view = render(<AgentTerminalBootstrap project={{ projectId: 'bootstrap', fullPath: '/workspace', displayName: 'Bootstrap' }}
    session={{ id: 'app-id', __provider: 'codex' }} onReady={ready} onError={error} />);
  const first = Socket.all[0];
  act(() => first.onopen?.());
  return { first, view, ready, error };
}

test('background startup connects the stable session without an input frame and detaches after acknowledgement', () => {
  const { first, view, ready, error } = setup();
  expect(view.container.innerHTML).toBe('');
  expect(first.sent.map((frame) => JSON.parse(frame))).toEqual([expect.objectContaining({
    type: 'init', sessionId: 'app-id', persistent: true, forceRestart: false, provider: 'codex',
  })]);
  act(() => first.onmessage?.({ data: JSON.stringify({ type: 'terminal_session', attachCommand: 'tmux attach' }) }));
  expect(ready).toHaveBeenCalledTimes(1);
  expect(error).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(Socket.all.length).toBe(1);
});

test('a transient disconnect retries the same id and cleanup cancels further connections', () => {
  const { first, view } = setup();
  act(() => first.close());
  act(() => { vi.advanceTimersByTime(1000); });
  const second = Socket.all[1];
  act(() => second.onopen?.());
  expect(JSON.parse(second.sent[0]).sessionId).toBe('app-id');
  act(() => second.close());
  view.unmount();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(Socket.all.length).toBe(2);
});

test('a refused launch surfaces its error and never loops or sends to another process', () => {
  const { first, ready, error } = setup();
  act(() => first.onmessage?.({ data: JSON.stringify({ type: 'error', message: 'Launch rejected' }) }));
  expect(error).toHaveBeenCalledWith('Launch rejected');
  expect(ready).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(Socket.all.length).toBe(1);
});
