import { useEffect, useRef } from 'react';

type Swipe = {
  pointerId: number;
  startX: number;
  startY: number;
  startedAt: number;
  width: number;
  dragging: boolean;
  furthest: number;
};

/** ProjectSidebarRegion lets a leftward drag dismiss the phone drawer from the session list. */
export function useSidebarSwipe(open: boolean, close: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const backdrop = panel.previousElementSibling as HTMLElement | null;
    let swipe: Swipe | null = null;

    const reset = () => {
      if (swipe?.dragging) {
        panel.style.removeProperty('transition');
        panel.style.removeProperty('transform');
        backdrop?.style.removeProperty('transition');
        backdrop?.style.removeProperty('opacity');
      }
      swipe = null;
    };

    const lostCapture = (event: PointerEvent) => {
      if (event.target === panel && event.pointerId === swipe?.pointerId) reset();
    };

    const start = (event: PointerEvent) => {
      reset();
      if (event.pointerType !== 'touch' || !event.isPrimary || !(event.target instanceof Element)) return;
      if (!event.target.closest('.sidebar-session-scroll')
        || event.target.closest('input, textarea, button, [contenteditable], [role="dialog"], [role="menu"]')) return;
      // Wide landscape layouts dock the sidebar instead of overlaying the chat.
      if (!backdrop || getComputedStyle(backdrop).display === 'none') return;
      swipe = {
        pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, startedAt: event.timeStamp,
        width: panel.clientWidth, dragging: false, furthest: 0,
      };
    };

    const move = (event: PointerEvent) => {
      if (!swipe || event.pointerId !== swipe.pointerId) return;
      const dx = swipe.startX - event.clientX;
      const dy = Math.abs(event.clientY - swipe.startY);
      if (!swipe.dragging) {
        if (Math.max(Math.abs(dx), dy) < 10) return;
        // Decide the axis once. Vertical and diagonal swipes stay with native scrolling.
        if (dx < 1.6 * dy || dx <= 0) return reset();
        swipe.dragging = true;
        panel.setPointerCapture?.(event.pointerId);
        panel.style.transition = 'none';
        if (backdrop) backdrop.style.transition = 'none';
      }
      const distance = Math.min(swipe.width, Math.max(0, dx));
      swipe.furthest = Math.max(swipe.furthest, distance);
      panel.style.transform = `translateX(-${distance}px)`;
      if (backdrop) backdrop.style.opacity = String(1 - distance / swipe.width);
    };

    const release = (event: PointerEvent) => {
      if (!swipe || event.pointerId !== swipe.pointerId) return;
      const distance = swipe.startX - event.clientX;
      const speed = distance / Math.max(1, event.timeStamp - swipe.startedAt);
      const dismiss = swipe.dragging && swipe.furthest - distance < 26
        && (distance > swipe.width / 3 || (distance > 46 && speed > 0.55));
      reset();
      if (dismiss) close();
    };

    panel.addEventListener('pointerdown', start);
    panel.addEventListener('pointermove', move, { passive: true });
    panel.addEventListener('pointerup', release);
    panel.addEventListener('pointercancel', reset);
    panel.addEventListener('lostpointercapture', lostCapture);
    return () => {
      reset();
      panel.removeEventListener('pointerdown', start);
      panel.removeEventListener('pointermove', move);
      panel.removeEventListener('pointerup', release);
      panel.removeEventListener('pointercancel', reset);
      panel.removeEventListener('lostpointercapture', lostCapture);
    };
  }, [open, close]);

  return panelRef;
}
