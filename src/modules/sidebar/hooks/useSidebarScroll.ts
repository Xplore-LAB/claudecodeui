import { useLayoutEffect, useRef } from 'react';
import type { UIEvent } from 'react';

import type { RecentConversationListItem, SidebarSearchMode } from '@/shared/types';

type Position = {
  top: number;
  anchors?: { id: string; offset: number }[];
};

// Keep a neighbour in case the first visible session itself moves to the top.
function rememberRows(view: HTMLElement, rows: HTMLCollection) {
  const top = view.getBoundingClientRect().top;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows[mid].getBoundingClientRect().top < top) lo = mid + 1;
    else hi = mid;
  }
  return [rows[lo], rows[lo + 1]].flatMap(row => {
    const id = row?.getAttribute('data-session-id');
    return id ? [{ id, offset: row.getBoundingClientRect().top - top }] : [];
  });
}

function restoreRows(view: HTMLElement, position: Position, conversations: RecentConversationListItem[]) {
  if (!position.anchors?.length) return position.top;
  const rows = view.querySelector('[data-recent-rows]')?.children;
  if (!rows) return position.top;
  const top = view.getBoundingClientRect().top;
  for (const anchor of position.anchors) {
    const index = conversations.findIndex(row => row.sessionId === anchor.id);
    // An update can promote this exact row. Follow its neighbour instead.
    if (index < 1 || !rows[index]) continue;
    return view.scrollTop + rows[index].getBoundingClientRect().top - top - anchor.offset;
  }
  return position.top;
}

/** SidebarContent remembers the four lists for this workspace, without persisting searches. */
export function useSidebarScroll(mode: SidebarSearchMode, filtered: boolean, loadingArchive: boolean,
  conversations: RecentConversationListItem[], loadNext?: () => void) {
  const viewport = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<SidebarSearchMode, Position>());
  const recent = mode === 'conversations' && !filtered ? conversations : null;
  const waiting = mode === 'archived' && loadingArchive;

  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || waiting || filtered) return;
    const restore = () => {
      const saved = positions.current.get(mode);
      if (!saved) return;
      const top = recent ? restoreRows(view, saved, recent) : saved.top;
      if (Math.abs(view.scrollTop - top) > 0.5) view.scrollTop = top;
      view.toggleAttribute('data-scrolled', view.scrollTop > 100);
    };
    restore();
    // Live updates can wrap to another line without changing the feed array.
    // Observe the entire list once instead of registering one observer per row.
    const list = recent && view.querySelector('[data-recent-rows]');
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (view.clientHeight && view.scrollTop > 100) restore();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [mode, filtered, waiting, recent]);

  function onScrollCapture(event: UIEvent<HTMLDivElement>) {
    const view = viewport.current;
    if (!view || event.target !== view || waiting) return;
    const top = Math.max(0, view.scrollTop);
    if (filtered) {
      view.toggleAttribute('data-scrolled', top > 100);
      return;
    }
    const previous = positions.current.get(mode)?.top ?? 0;
    const rows = recent && top > 100 && view.querySelector('[data-recent-rows]')?.children;
    positions.current.set(mode, { top, anchors: rows ? rememberRows(view, rows) : undefined });
    view.toggleAttribute('data-scrolled', top > 100);
    if (recent && loadNext && top > previous && view.scrollHeight - view.clientHeight - top < 200) loadNext();
  }

  function scrollToTop() {
    const view = viewport.current;
    if (!view || view.scrollTop <= 0) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // A long native smooth scroll can take over a second. Show the new rows directly.
    const far = view.scrollTop > Math.min(300, view.clientHeight);
    view.scrollTo({ top: 0, behavior: reduced || far ? 'auto' : 'smooth' });
    if (far && !reduced) view.animate?.([
      { opacity: 0.65, transform: 'translateY(-5px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 145, easing: 'ease-out' });
  }

  return { viewport, onScrollCapture, scrollToTop };
}
