import { useLayoutEffect, useState } from 'react';

/** Dialog and ActionMenu release focus immediately but keep a non-interactive exit frame. */
export function useLayerPresence(open: boolean) {
  // Remember only surfaces that were visible, never mount a closed menu just to hide it.
  const [retained, setRetained] = useState(open);
  const exiting = !open && retained && window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;
  if (open !== retained && !exiting) setRetained(open);

  useLayoutEffect(() => {
    if (!exiting) return;
    // Cancel on reopen. Also settles when animations are interrupted by the browser.
    const timer = window.setTimeout(() => setRetained(false), 135);
    return () => window.clearTimeout(timer);
  }, [exiting]);
  return open || retained;
}
