import { useSyncExternalStore } from 'react';

import { api } from '@/shared/api';

// Keep the running version and available host tools consistent across workspace views.
let health: { version: string | null; hostPanel: boolean | null } = { version: null, hostPanel: null };
const listeners = new Set<() => void>();
let request: AbortController | undefined;

/** Recheck the running host independently of GitHub availability. */
export async function refreshServerHealth() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const timeout = window.setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await api.system.health(controller.signal);
    if (!response.ok) return;
    const data = await response.json();
    if (controller.signal.aborted) return;
    health = {
      version: typeof data.version === 'string' && data.version ? data.version : null,
      hostPanel: typeof data.hostPanel === 'boolean' ? data.hostPanel : null,
    };
    listeners.forEach(notify => notify());
  } catch { /* Some older proxies do not forward the health endpoint. */ }
  finally { window.clearTimeout(timeout); }
}

function refreshWhenVisible() {
  if (!document.hidden) void refreshServerHealth();
}

// A tab may stay open across multiple server upgrades.
let timer: number | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    void refreshServerHealth();
    timer = window.setInterval(refreshWhenVisible, 5 * 60_000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('online', refreshServerHealth);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    request?.abort();
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', refreshWhenVisible);
    window.removeEventListener('online', refreshServerHealth);
  };
}

const getHealth = () => health;

/** The authenticated APIs enforce ownership. Older servers rely on the build switch for visibility. */
export function useServerHealth() {
  const snapshot = useSyncExternalStore(subscribe, getHealth);
  return { version: snapshot.version, hostPanel: snapshot.hostPanel ?? (import.meta.env.VITE_HOST_PANEL === '1') };
}
