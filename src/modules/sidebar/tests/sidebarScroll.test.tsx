import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useSidebarScroll } from '@/modules/sidebar/hooks/useSidebarScroll';
import type { RecentConversationListItem } from '@/shared/types';

const rows: RecentConversationListItem[] = Array.from({ length: 10 }, (_, i) => ({
  sessionId: 's' + i, provider: 'codex', projectId: 'p', projectDisplayName: 'Project',
  sessionTitle: 'Session ' + i, lastActivity: '2026-12-15T00:00:00Z',
}));

function List({ filtered = false, items = rows, load }: {
  filtered?: boolean;
  items?: RecentConversationListItem[];
  load?: () => void;
}) {
  const { viewport, onScrollCapture } = useSidebarScroll('conversations', filtered, false, items, load);
  return <div key={String(filtered)} onScrollCapture={onScrollCapture}>
    <div ref={viewport} data-testid="viewport">
      <div data-recent-rows="">
        {items.map(({ sessionId }, index) => (
          <div key={sessionId} data-session-id={sessionId} ref={row => {
            if (row) row.getBoundingClientRect = () => new DOMRect(0, index * 60 - (viewport.current?.scrollTop ?? 0), 300, 60);
          }} />
        ))}
      </div>
    </div>
  </div>;
}

test('an inserted row preserves the visible session and a search cannot overwrite its position', () => {
  const { getByTestId, rerender } = render(<List />);
  const view = () => getByTestId('viewport');
  fireEvent.scroll(view(), { target: { scrollTop: 166 } });
  const items = [{ ...rows[0], sessionId: 'new' }, ...rows];
  rerender(<List items={items} />);
  expect(view().scrollTop).toBe(226);
  rerender(<List filtered />);
  fireEvent.scroll(view(), { target: { scrollTop: 35 } });
  rerender(<List items={items} />);
  expect(view().scrollTop).toBe(226);
  const promoted = [items[4], ...items.filter(row => row !== items[4])];
  rerender(<List items={promoted} />);
  expect(view().scrollTop).toBe(226);
});

test('prefetch only when moving down near the end of unfiltered recents', () => {
  const load = vi.fn();
  const { getByTestId, rerender } = render(<List load={load} />);
  const view = getByTestId('viewport');
  Object.defineProperties(view, { clientHeight: { value: 200 }, scrollHeight: { value: 600 } });
  fireEvent.scroll(view, { target: { scrollTop: 158 } });
  expect(load).not.toHaveBeenCalled();
  fireEvent.scroll(view, { target: { scrollTop: 278 } });
  fireEvent.scroll(view, { target: { scrollTop: 253 } });
  rerender(<List filtered load={load} />);
  fireEvent.scroll(getByTestId('viewport'), { target: { scrollTop: 270 } });
  expect(load).toHaveBeenCalledTimes(1);
});

test('a live preview wrapping above the viewport keeps the same visible session in place', () => {
  let resize = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  try {
    const { getByTestId, unmount } = render(<List />);
    const view = getByTestId('viewport');
    Object.defineProperty(view, 'clientHeight', { value: 300 });
    fireEvent.scroll(view, { target: { scrollTop: 166 } });
    const anchor = view.querySelector<HTMLElement>('[data-session-id="s3"]')!;
    anchor.getBoundingClientRect = () => new DOMRect(0, 199 - view.scrollTop, 300, 60);
    resize();
    expect(view.scrollTop).toBe(185);
    resize();
    expect(view.scrollTop).toBe(185);
    unmount();
    expect(disconnect).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
