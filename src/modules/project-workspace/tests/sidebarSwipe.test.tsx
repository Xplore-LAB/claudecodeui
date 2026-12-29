import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useSidebarSwipe } from '@/modules/project-workspace/hooks/useSidebarSwipe';

function Drawer({ close }: { close: () => void }) {
  const ref = useSidebarSwipe(true, close);
  return <div>
    <button type="button">Backdrop</button>
    <div ref={ref} data-testid="panel">
      <div className="sidebar-session-scroll"><a href="/session/a">Conversation</a><button type="button">Menu</button></div>
    </div>
  </div>;
}

test('a horizontal swipe can be cancelled or reversed and never starts on menu buttons', () => {
  const close = vi.fn();
  const { getByText, getByTestId } = render(<Drawer close={close} />);
  const panel = getByTestId('panel');
  Object.defineProperty(panel, 'clientWidth', { value: 330 });
  const send = (type: string, x: number, y = 0, node = getByText('Conversation')) => {
    fireEvent(node, Object.assign(new Event(type, { bubbles: true }), {
      pointerId: 1, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y,
    }));
  };
  send('pointerdown', 250, 0, getByText('Menu'));
  send('pointermove', 80);
  send('pointerup', 80);
  send('pointerdown', 250);
  send('pointermove', 220, 35);
  send('pointermove', 80, 45);
  send('pointerup', 80, 45);
  expect(panel.style.transform).toBe('');
  send('pointerdown', 250);
  send('pointermove', 80);
  expect(panel.style.transform).toBe('translateX(-170px)');
  send('pointercancel', 80);
  expect(panel.style.transform).toBe('');
  send('pointerdown', 250);
  send('pointermove', 80);
  send('pointerup', 129);
  expect(close).not.toHaveBeenCalled();
  send('pointerdown', 250);
  send('pointermove', 80);
  send('pointerup', 80);
  expect(close).toHaveBeenCalledTimes(1);
  expect(panel.style.transform).toBe('');
});
