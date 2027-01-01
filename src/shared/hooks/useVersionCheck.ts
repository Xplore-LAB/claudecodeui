import { useSyncExternalStore } from 'react';

import { api } from '@/shared/api';
import { refreshServerHealth, useServerHealth } from '@/shared/hooks/useServerHealth';
import { APP_VERSION } from '@/shared/constants';
import type { ReleaseInfo } from '@/shared/types';
import { newerXploreVersion, parseXploreRelease } from '@/shared/utils';

const CHANNEL_KEY = 'cloudcli.xplore.previews';

function readPreviews() {
  try { return window.localStorage.getItem(CHANNEL_KEY) === '1'; } catch { return false; }
}

type Check = {
  previews: boolean;
  status: 'checking' | 'ready' | 'unavailable';
  release: ReleaseInfo | null;
};

// The sidebar and About screen must display the same answer and share a single poll.
let snapshot: Check = { previews: readPreviews(), status: 'checking', release: null };
const subscribers = new Set<() => void>();
let lastAttempt = 0;
let pending: Promise<void> | undefined;
let active: AbortController | undefined;
let interval: number | undefined;

function publish(next: Check) {
  snapshot = next;
  subscribers.forEach(notify => notify());
}

function checkNow() {
  if (pending) return pending;
  lastAttempt = Date.now();
  const { previews } = snapshot;
  const controller = new AbortController();
  active = controller;
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  publish({ ...snapshot, status: 'checking' });
  pending = (async () => {
    try {
      const response = await api.system.xploreRelease(controller.signal, previews);
      if (!response.ok) throw new Error('Release check failed');
      const release = parseXploreRelease(await response.json(), previews);
      if (controller !== active) return;
      if (!release) throw new Error('No compatible Web release');
      publish({ previews, status: 'ready', release });
    } catch {
      // A temporary network failure must not dismiss an already discovered update.
      if (controller === active) publish({ ...snapshot, status: 'unavailable' });
    }
  })().finally(() => {
    window.clearTimeout(timeout);
    if (controller === active) pending = undefined;
  });
  return pending;
}

function selectPreviews(previews: boolean) {
  if (previews === snapshot.previews) return;
  try { window.localStorage.setItem(CHANNEL_KEY, previews ? '1' : '0'); } catch { /* Session only. */ }
  active?.abort();
  pending = undefined;
  publish({ previews, status: 'checking', release: null });
  void checkNow();
}

function pollWhenVisible() {
  const retryAfter = snapshot.status === 'unavailable' ? 5 : 30;
  if (!document.hidden && (!lastAttempt || Date.now() - lastAttempt >= retryAfter * 60_000)) void checkNow();
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    pollWhenVisible();
    interval = window.setInterval(pollWhenVisible, 60_000);
    document.addEventListener('visibilitychange', pollWhenVisible);
    window.addEventListener('online', pollWhenVisible);
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size) return;
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', pollWhenVisible);
    window.removeEventListener('online', pollWhenVisible);
  };
}

const getSnapshot = () => snapshot;

/** Share Xplore release notifications across the sidebar and About without changing the installed server. */
export function useVersionCheck() {
  const { status, release, previews } = useSyncExternalStore(subscribe, getSnapshot);
  const { version: runningVersion } = useServerHealth();

  return {
    status,
    previews,
    selectPreviews,
    checkNow: () => Promise.all([checkNow(), refreshServerHealth()]),
    currentVersion: APP_VERSION,
    releaseInfo: release,
    latestVersion: release?.version ?? null,
    updateAvailable: !!release && newerXploreVersion(release.version, APP_VERSION),
    runningVersion,
    restartRequired: !!runningVersion && runningVersion !== APP_VERSION,
  };
}
