import { useSyncExternalStore } from 'react';

function sidebarBreakpoint(condition: string) {
  let query: MediaQueryList | undefined;
  const read = () => (query ??= window.matchMedia(condition));
  return {
    subscribe(onChange: () => void) {
      const media = read();
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    matches: () => read().matches,
  };
}

/** Tailwind's `md` breakpoint — the width the sidebar swaps layouts at. */
const touchLayout = sidebarBreakpoint('(max-width: 767px)');
const shortLayout = sidebarBreakpoint('(max-height: 700px)');

/**
 * True while the sidebar is in its touch layout.
 *
 * Every sidebar row has two designs — a tappable card and a dense desktop
 * button — and both used to be rendered with the wrong one hidden by CSS. On a
 * workspace with a few projects expanded that made roughly two in five sidebar
 * DOM nodes invisible markup that React still had to build, diff and hold. The
 * rows read this instead and render only the design that is on screen.
 *
 * One `MediaQueryList` is shared by every caller, so the number of rows does
 * not change the number of listeners, and `useSyncExternalStore` re-renders
 * them only when the breakpoint is actually crossed.
 */
export function useCompactSidebar(): boolean {
  return useSyncExternalStore(touchLayout.subscribe, touchLayout.matches);
}

/** Short desktop windows share the drawer's tools menu while keeping mouse-sized rows. */
export function useShortSidebar(): boolean {
  return useSyncExternalStore(shortLayout.subscribe, shortLayout.matches);
}
