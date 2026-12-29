import { useSyncExternalStore } from 'react';

import { api } from '@/shared/api';
import { useServerHealth } from '@/shared/hooks/useServerHealth';
import { APP_VERSION } from '@/shared/constants';
import type { ReleaseInfo } from '@/shared/types';
import { newerXploreVersion, parseXploreRelease } from '@/shared/utils';

type Check = {
  status: 'checking' | 'ready' | 'unavailable';
  release: ReleaseInfo | null;
};

// The sidebar and About screen must display the same answer and share a single poll.
let snapshot: Check = { status: 'checking', release: null };
const subscribers = new Set<() => void>();
let lastAttempt = 0;
let pending: Promise<void> | undefined;
let interval: number | undefined;

function publish(next: Check) {
  snapshot = next;
  subscribers.forEach(notify => notify());
}

function checkNow() {
  if (pending) return pending;
  lastAttempt = Date.now();
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12_000);
  publish({ ...snapshot, status: 'checking' });
  pending = (async () => {
    try {
      const response = await api.system.xploreRelease(controller.signal);
      if (!response.ok) throw new Error('Release check failed');
      const release = parseXploreRelease(await response.json());
      if (!release) throw new Error('No compatible Web release');
      publish({ status: 'ready', release });
    } catch {
      // A temporary network failure must not dismiss an already discovered update.
      publish({ ...snapshot, status: 'unavailable' });
    }
  })().finally(() => {
    window.clearTimeout(timeout);
    pending = undefined;
  });
  return pending;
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
  const { status, release } = useSyncExternalStore(subscribe, getSnapshot);
  const { version: runningVersion } = useServerHealth();

  return {
    status,
    checkNow,
    currentVersion: APP_VERSION,
    releaseInfo: release,
    latestVersion: release?.version ?? null,
    updateAvailable: !!release && newerXploreVersion(release.version, APP_VERSION),
    runningVersion,
    restartRequired: !!runningVersion && runningVersion !== APP_VERSION,
  };
}
