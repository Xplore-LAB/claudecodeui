import { appConfigDb } from '@/modules/database/index.js';
import type { DeviceNotificationPayload } from '@/shared/types.js';

type FeedEvent = { id: number; at: number; payload: DeviceNotificationPayload; dedupeKey?: string };
type FeedResult = { cursor: number; events: FeedEvent[] };
const listeners = new Map<number, Set<() => void>>();
const MAX_EVENTS = 100;

function read(userId: number): FeedEvent[] {
  try {
    const parsed: unknown = JSON.parse(appConfigDb.get(`notification-feed:${userId}`) || '[]');
    return Array.isArray(parsed) ? parsed.filter((event) => Number.isSafeInteger(event?.id) && event?.payload).slice(-MAX_EVENTS) : [];
  } catch { return []; }
}

/** Used by Android endpoint enrollment to set a baseline before the receiver starts, so a subsequent test or completion cannot be skipped. */
export function notificationFeedCursor(userId: number): number { return read(userId).at(-1)?.id ?? 0; }

/** Used by the dispatcher to retain a bounded, restart-safe per-user feed for native background clients. Returns false for a repeated stable terminal event. */
export function appendNotificationFeed(userId: number, payload: DeviceNotificationPayload, dedupeKey?: string | null): boolean {
  const events = read(userId);
  if (dedupeKey?.startsWith('terminal:') && events.some((event) => event.dedupeKey === dedupeKey)) return false;
  const id = Math.max(Date.now(), (events.at(-1)?.id ?? 0) + 1);
  events.push({ id, at: Date.now(), payload: { ...payload, data: { ...payload.data, eventId: String(id) } }, ...(dedupeKey ? { dedupeKey } : {}) });
  appConfigDb.set(`notification-feed:${userId}`, JSON.stringify(events.slice(-MAX_EVENTS)));
  listeners.get(userId)?.forEach((listener) => listener());
  return true;
}

/** Used by the authenticated events route for long polling. A missing cursor establishes a baseline and never replays historical notifications on first enable. */
export async function pollNotificationFeed(userId: number, after: number | null, signal: AbortSignal): Promise<FeedResult> {
  const snapshot = (): FeedResult => {
    const events = read(userId);
    return { cursor: events.at(-1)?.id ?? after ?? 0, events: after === null ? [] : events.filter((event) => event.id > after && event.at > Date.now() - 24 * 60 * 60_000) };
  };
  const initial = snapshot();
  if (after === null || initial.events.length || signal.aborted) return initial;
  return new Promise((resolve) => {
    const waiting = listeners.get(userId) ?? new Set<() => void>();
    listeners.set(userId, waiting);
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      waiting.delete(finish);
      if (!waiting.size) listeners.delete(userId);
      resolve(snapshot());
    };
    const timer = setTimeout(finish, 25_000);
    timer.unref();
    waiting.add(finish);
    signal.addEventListener('abort', finish, { once: true });
  });
}
