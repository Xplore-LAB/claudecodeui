import { useCallback, useState } from 'react';

import { useAuth } from '@/modules/auth';

type Position = { page: number; total: number; at: number };
type History = Record<string, { position?: Position; starred?: boolean }>;

function load(key: string): History {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as History : {};
  } catch { return {}; }
}

/** Keep small reading preferences separate from the browser's potentially large PDF blobs. */
export function useReadingHistory(activeKey: string | undefined) {
  const { user } = useAuth();
  const storage = 'cloudcli:reading:' + JSON.stringify([import.meta.env.BASE_URL, user?.id ?? user?.username]);
  // Retain the visible progress even when the browser blocks persistent storage.
  const [history, setHistory] = useState(() => load(storage));
  // The reader remains usable if the user has disabled storage.
  const [failed, setFailed] = useState(false);
  const update = useCallback((key: string, patch: History[string]) => {
    const saved = load(storage);
    const merge = (previous: History) => ({ ...previous, [key]: { ...previous[key], ...patch } });
    try {
      const next = merge(saved);
      localStorage.setItem(storage, JSON.stringify(next));
      setHistory(next);
      setFailed(false);
    } catch {
      setHistory(merge);
      setFailed(true);
    }
  }, [storage]);
  const onViewedPage = useCallback((page: number, total: number) => {
    if (activeKey && Number.isInteger(page) && Number.isInteger(total) && page > 0 && page <= total) {
      update(activeKey, { position: { page, total, at: Date.now() } });
    }
  }, [activeKey, update]);
  return { history, failed, onViewedPage, star: (key: string) => update(key, { starred: !history[key]?.starred }) };
}
