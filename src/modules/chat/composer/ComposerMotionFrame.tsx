import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/** ChatComposer changes the space above the toolbar without animating the text field or retaining stale actions. */
export function ComposerMotionFrame({ children, area }: { children: ReactNode; area: 'draft' | 'queue' }) {
  // Measure natural content separately so animation frames never feed back into autosizing.
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const inner = content.current;
    const frame = inner?.parentElement;
    if (!inner || !frame?.animate || !window.ResizeObserver || !window.matchMedia) return;
    const mobile = window.matchMedia('(max-width: 767px), (pointer: coarse)');
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let last: DOMRectReadOnly | undefined;
    let animation: Animation | undefined;
    const reset = () => {
      animation?.cancel();
      animation = undefined;
      last = undefined;
    };
    const observer = new ResizeObserver(([entry]) => {
      const before = last;
      last = entry.contentRect;
      if (!before || !mobile.matches || reduced.matches || !last.width || before.width !== last.width
        || document.hidden || inner.querySelector('textarea:disabled')) {
        animation?.cancel();
        return;
      }
      if (before.height === last.height) return;
      // Retarget from the visible height on fast typing, deletion or queue polling.
      const from = animation?.playState === 'running' ? frame.getBoundingClientRect().height : before.height;
      animation?.cancel();
      if (Math.abs(from - last.height) < 1) return;
      animation = frame.animate([{ height: from + 'px' }, { height: last.height + 'px' }], {
        duration: area === 'draft' ? 145 : 180,
        easing: 'cubic-bezier(.22,.78,.25,1)',
      });
    });
    observer.observe(inner);
    // Keyboard and orientation changes must follow the OS viewport immediately.
    window.visualViewport?.addEventListener('resize', reset);
    reduced.addEventListener?.('change', reset);
    mobile.addEventListener?.('change', reset);
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener('resize', reset);
      reduced.removeEventListener?.('change', reset);
      mobile.removeEventListener?.('change', reset);
      reset();
    };
  }, [area]);

  return <div data-composer-motion={area}>
    <div className="flow-root" ref={content}>{children}</div>
  </div>;
}
