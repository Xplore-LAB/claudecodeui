import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, afterEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import MessageCopyControl from '@/modules/chat/transcript/MessageCopyControl';

beforeAll(async () => { await i18n.loadNamespaces(['chat']); });

const { copy } = vi.hoisted(() => ({ copy: vi.fn() }));
vi.mock('@/shared/utils', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  copyTextToClipboard: copy,
}));

afterEach(() => { copy.mockReset(); vi.useRealTimers(); });

test('pending clipboard writes show busy feedback and reject repeat clicks', async () => {
  let finish!: (success: boolean) => void;
  copy.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  render(<MessageCopyControl content="hello" messageType="assistant" />);
  const button = screen.getByRole('button', { name: 'Copy message' });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.getAttribute('aria-busy')).toBe('true');
  expect((button as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toBe('Copying…');
  expect(copy).toHaveBeenCalledExactlyOnceWith('hello');
  await act(async () => finish(true));
  expect(screen.getByRole('status').textContent).toBe('Message copied');
  expect(button.getAttribute('aria-busy')).toBe('false');
});

test('clipboard rejection displays a retryable error, followed by success', async () => {
  copy.mockRejectedValueOnce(new Error('Clipboard blocked')).mockResolvedValueOnce(true);
  render(<MessageCopyControl content="hello" messageType="user" />);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy message' })));
  const status = screen.getByRole('status');
  expect(status.textContent).toBe('Copy failed. Try again.');
  expect(status.className).toContain('text-destructive');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy failed. Try again.' })));
  expect(status.textContent).toBe('Message copied');
  expect(copy).toHaveBeenCalledTimes(2);
});

test('late clipboard completion cannot mark changed content as copied', async () => {
  let finish!: (success: boolean) => void;
  copy.mockImplementation(() => new Promise<boolean>((resolve) => { finish = resolve; }));
  const view = render(<MessageCopyControl content="old" messageType="user" />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy message' }));
  view.rerender(<MessageCopyControl content="new" messageType="user" />);
  await act(async () => finish(true));
  expect(screen.getByRole('status').textContent).toBe('');
  expect((screen.getByRole('button', { name: 'Copy message' }) as HTMLButtonElement).disabled).toBe(false);
});

test('success feedback expires and unmount clears its timer', async () => {
  vi.useFakeTimers();
  copy.mockResolvedValue(true);
  const view = render(<MessageCopyControl content="hello" messageType="user" />);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy message' })));
  act(() => { vi.advanceTimersByTime(2000); });
  expect(screen.getByRole('status').textContent).toBe('');
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy message' })));
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test('the portalled format picker returns focus to its trigger on Escape or selection', async () => {
  render(<MessageCopyControl content="**answer**" messageType="assistant" />);
  const trigger = screen.getByRole('button', { name: /select copy format/i });
  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: /copy as (plain )?text/i }));
  expect(document.activeElement).toBe(trigger);
  copy.mockResolvedValueOnce(true);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy message' })); });
  expect(copy).toHaveBeenCalledWith('answer');
});
