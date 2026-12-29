import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { useListMotion } from '@/shared/hooks/useListMotion';
import { ActionMenu } from '@/shared/ui/ActionMenu';
import { Dialog, DialogContent } from '@/shared/ui/Dialog';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function TestList({ order }: { order: string[] }) {
  const ref = useListMotion<HTMLDivElement>(JSON.stringify(order));
  return <div data-list-viewport data-testid="viewport">
    <div ref={ref}>{order.map((id, index) => (
      <div key={id} data-motion-id={id} ref={node => {
        if (node) Object.defineProperties(node, {
          offsetTop: { configurable: true, value: 60 * index },
          offsetHeight: { configurable: true, value: 60 },
        });
      }}>{id}</div>
    ))}</div>
  </div>;
}

test('only displaced rows move, no replay on status updates or while reading history', () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  try {
    const { rerender } = render(<TestList order={['a', 'b', 'c']} />);
    expect(animate).not.toHaveBeenCalled();
    rerender(<TestList order={['b', 'a', 'c']} />);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate).toHaveBeenCalledWith([
      expect.objectContaining({ transform: 'translateY(60px)' }),
      expect.objectContaining({ transform: 'translateY(0)' }),
    ], expect.objectContaining({ duration: 235 }));
    rerender(<TestList order={['b', 'a', 'c']} />);
    expect(cancel).not.toHaveBeenCalled();
    screen.getByTestId('viewport').scrollTop = 160;
    rerender(<TestList order={['c', 'b', 'a']} />);
    expect(cancel).toHaveBeenCalledTimes(2);
    screen.getByTestId('viewport').scrollTop = 0;
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    rerender(<TestList order={['a', 'b', 'c']} />);
    expect(animate).toHaveBeenCalledTimes(2);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  }
});

test('Escape closes only the menu and immediately releases its focus during exit', () => {
  vi.useFakeTimers();
  vi.spyOn(window, 'matchMedia').mockImplementation(q => ({ matches: q.includes('no-preference') }) as MediaQueryList);
  const closeDrawer = vi.fn();
  window.addEventListener('keydown', closeDrawer);
  try {
    render(<ActionMenu portal label="More" items={[{ key: 'a', label: 'Action', onSelect: vi.fn() }]} />);
    const button = screen.getByRole('button');
    fireEvent.click(button);
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(closeDrawer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(menu.hasAttribute('inert')).toBe(true);
    fireEvent.click(button);
    act(() => vi.advanceTimersByTime(160));
    expect(screen.getByRole('menu').hasAttribute('inert')).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => vi.advanceTimersByTime(160));
    expect(menu.isConnected).toBe(false);
  } finally {
    window.removeEventListener('keydown', closeDrawer);
  }
});

test('dialog exit stops trapping keys immediately, reduced motion skips retention', () => {
  vi.useFakeTimers();
  const preference = vi.spyOn(window, 'matchMedia').mockImplementation(q => ({ matches: q.includes('no-preference') }) as MediaQueryList);
  const panel = (open: boolean) => <Dialog open={open}><DialogContent>Panel</DialogContent></Dialog>;
  const { rerender } = render(panel(true));
  const first = screen.getByRole('dialog');
  rerender(panel(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(first.closest('[inert]')).toBeTruthy();
  expect(document.body.style.overflow).not.toBe('hidden');
  act(() => vi.advanceTimersByTime(160));
  expect(first.isConnected).toBe(false);
  preference.mockReturnValue({ matches: false } as MediaQueryList);
  rerender(panel(true));
  const second = screen.getByRole('dialog');
  rerender(panel(false));
  expect(second.isConnected).toBe(false);
});
