import { render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { ComposerMotionFrame } from '@/modules/chat/composer/ComposerMotionFrame';

test('animate space only, retarget interruptions, release controls immediately and honor reduced motion', () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel, playState: 'running' }));
  const reduced = { matches: false };
  const preference = vi.spyOn(window, 'matchMedia').mockImplementation(query =>
    (query.includes('reduce') ? reduced : { matches: true }) as MediaQueryList);
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  let update: ResizeObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { update = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const resize = (height: number, width = 340) => update([
    { contentRect: { height, width } } as ResizeObserverEntry,
  ], {} as ResizeObserver);
  try {
    const { container, rerender, unmount } = render(
      <ComposerMotionFrame area="queue"><button>Recall</button></ComposerMotionFrame>,
    );
    const frame = container.firstElementChild!;
    resize(48);
    resize(48);
    expect(animate).not.toHaveBeenCalled();
    rerender(<ComposerMotionFrame area="queue">{null}</ComposerMotionFrame>);
    expect(container.querySelector('button')).toBeNull();
    resize(0);
    expect(animate).toHaveBeenCalledWith([{ height: '48px' }, { height: '0px' }], expect.anything());
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ height: 19 } as DOMRect);
    resize(48);
    expect(animate).toHaveBeenLastCalledWith([{ height: '19px' }, { height: '48px' }], expect.anything());
    expect(cancel).toHaveBeenCalled();
    resize(64, 390);
    reduced.matches = true;
    resize(0, 390);
    expect(animate).toHaveBeenCalledTimes(2);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    preference.mockRestore();
    if (original) Object.defineProperty(HTMLElement.prototype, 'animate', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
  }
});
