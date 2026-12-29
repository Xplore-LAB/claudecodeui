import { useLayoutEffect, useRef } from 'react';

type Row = { top: number; height: number; element: HTMLElement };

/** Sidebar recents and chat queues share a short move between two committed orders. */
export function useListMotion<T extends HTMLElement>(order: string, enabled = true) {
  const list = useRef<T>(null);
  const previous = useRef<Map<string, Row>>(new Map());

  useLayoutEffect(() => {
    const parent = list.current;
    const before = previous.current;
    const next = new Map<string, Row>();
    previous.current = next;
    if (!enabled || !parent || !parent.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    // The positioned parent makes offsets independent of page and drawer scroll.
    // Bound reads on a paginated history. Read every rect before starting any animation.
    const viewport = parent.closest<HTMLElement>('[data-list-viewport], .sidebar-session-scroll > div');
    const limit = (viewport?.clientHeight || window.innerHeight) + 80;
    for (const child of parent.children) {
      if (!(child instanceof HTMLElement) || !child.dataset.motionId) continue;
      const top = child.offsetTop;
      if (top > limit) break;
      next.set(child.dataset.motionId, { top, height: child.offsetHeight, element: child });
    }
    if (!before.size || (viewport?.scrollTop ?? 0) > 40
      || parent.closest('.workspace-touch-sidebar-closed') || parent.querySelector('input, [aria-expanded="true"]')) return;

    const running: Animation[] = [];
    for (const [id, row] of next) {
      const old = before.get(id);
      const delta = old ? old.top - row.top : 0;
      if (!row.height || (old && (row.element !== old.element || Math.abs(old.height - row.height) > 2))) continue;
      if (!delta && (old || row.top !== 0)) continue;
      // Limit long jumps; a promoted row stays opaque above the rows making room.
      const travel = Math.max(-100, Math.min(100, delta || -7));
      const raised = delta > 0;
      const layer = raised ? { zIndex: 1, backgroundColor: 'hsl(var(--card))' } : {};
      running.push(row.element.animate([
        { ...layer, transform: 'translateY(' + travel + 'px)', opacity: old && Math.abs(delta) <= 100 ? 1 : 0.25 },
        { ...layer, transform: 'translateY(0)', opacity: 1 },
      ], { duration: raised ? 235 : 190, easing: 'cubic-bezier(.2,.72,.23,1)' }));
    }
    return () => running.forEach(animation => animation.cancel());
  }, [enabled, order]);

  return list;
}
