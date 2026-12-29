import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import TerminalShortcutsPanel from '@/modules/shell/TerminalShortcutsPanel';

beforeAll(async () => { await i18n.loadNamespaces(['settings']); });
afterEach(() => { vi.unstubAllGlobals(); });

function setup() {
  const send = vi.fn();
  const wsRef = { current: { readyState: WebSocket.OPEN, send } as unknown as WebSocket };
  const inputModifierRef = { current: null as ((input: string) => string) | null };
  const props = { wsRef, inputModifierRef, terminalRef: { current: null } };
  const view = render(<TerminalShortcutsPanel {...props} isConnected />);
  const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  return { props, send, tap, view, inputModifierRef };
}

test('Ctrl and Alt consume a single xterm key or cursor shortcut and cannot leak across disconnects', () => {
  const { props, send, tap, view, inputModifierRef } = setup();
  tap('CTRL');
  expect(screen.getByRole('button', { name: 'CTRL' }).getAttribute('aria-pressed')).toBe('true');
  act(() => {
    expect(inputModifierRef.current?.('a')).toBe('\x01');
    expect(inputModifierRef.current).toBeNull();
  });
  tap('ALT');
  act(() => { expect(inputModifierRef.current?.('b')).toBe('\x1bb'); });
  tap('CTRL');
  tap('Arrow Up');
  tap('Arrow Up');
  tap('ALT');
  tap('CTRL');
  tap('Arrow Left');
  tap('Ctrl+C');
  expect(send.mock.calls.map(([frame]) => JSON.parse(frame).data)).toEqual(['\x1b[1;5A', '\x1b[A', '\x1b[1;7D', '\x03']);
  tap('CTRL');
  act(() => { expect(inputModifierRef.current?.('中文输入')).toBe('中文输入'); });
  tap('ALT');
  view.rerender(<TerminalShortcutsPanel {...props} isConnected={false} />);
  expect(inputModifierRef.current).toBeNull();
  view.rerender(<TerminalShortcutsPanel {...props} isConnected />);
  expect(inputModifierRef.current).toBeNull();
});

test('paste errors are actionable and late clipboard reads never reach a replacement connection', async () => {
  const { props, tap, send } = setup();
  let resolve!: (value: string) => void;
  const delayed = new Promise<string>(done => { resolve = done; });
  const readText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockReturnValueOnce(delayed);
  vi.stubGlobal('navigator', { clipboard: { readText } });
  tap('Paste');
  const warning = await screen.findByRole('alert');
  fireEvent.click(warning);
  expect(screen.queryByRole('alert')).toBeNull();
  tap('Paste');
  tap('Paste');
  expect(readText).toHaveBeenCalledTimes(2);
  props.wsRef.current = { readyState: WebSocket.OPEN, send } as unknown as WebSocket;
  await act(async () => { resolve('old draft'); });
  expect(send).not.toHaveBeenCalled();
});
