import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

/** Floating disclosures used by the sidebar, workspace header and chat toolbar. */
export function PopupDetails({ className, children, closeOnSelect = false }: {
  className: string;
  children: ReactNode;
  closeOnSelect?: boolean;
}) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const popup = ref.current;
    if (!popup) return;
    const closeOutside = (event: Event) => {
      if (popup.open && event.target instanceof Node && !popup.contains(event.target)) {
        popup.open = false;
      }
    };
    const onEscape = (event: KeyboardEvent) => {
      if (!popup.open || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[data-escape-layer], [role="dialog"], [role="menu"]')) return;
      // The enclosing drawer listens on window. One Escape dismisses just this popup.
      event.preventDefault();
      popup.open = false;
      popup.querySelector('summary')?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', onEscape);
    };
  }, []);

  return (
    <details ref={ref} className={className} onClick={event => {
      if (!closeOnSelect || !(event.target instanceof Element)) return;
      const item = event.target.closest('button, a[href]');
      const popup = event.currentTarget;
      if (!item || !popup.contains(item) || !popup.open) return;
      popup.open = false;
      if (popup.contains(document.activeElement)) popup.querySelector('summary')?.focus({ preventScroll: true });
    }}>
      {children}
    </details>
  );
}
