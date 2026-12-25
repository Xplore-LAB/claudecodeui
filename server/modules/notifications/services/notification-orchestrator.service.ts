// web-push has no declarations in this installation.
// @ts-expect-error -- runtime dependency is installed and exercised by channel tests.
import webPush from 'web-push';

import type { DeviceNotificationEvent, DeviceNotificationPayload } from '@/shared/types.js';
import { appendNotificationFeed } from '@/modules/notifications/services/notification-feed.service.js';
import { notificationPreferencesDb, pushSubscriptionsDb, sessionsDb } from '@/modules/database/index.js';
import { sendDesktopNotification as sendDesktopNotificationToClients } from '@/modules/notifications/services/desktop-notification-clients.service.js';

const KIND_TO_PREF_KEY: Record<string, string> = {
  action_required: 'actionRequired',
  stop: 'stop',
  error: 'error'
};

const PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  system: 'System'
};

const recentEventKeys = new Map<string, number>();
const DEDUPE_WINDOW_MS = 20000;

const cleanupOldEventKeys = () => {
  const now = Date.now();
  for (const [key, timestamp] of recentEventKeys.entries()) {
    if (now - timestamp > DEDUPE_WINDOW_MS) {
      recentEventKeys.delete(key);
    }
  }
};

function isNotificationEventEnabled(preferences: ReturnType<typeof notificationPreferencesDb.getPreferences>, event: DeviceNotificationEvent) {
  const prefEventKey = KIND_TO_PREF_KEY[event.kind || 'info'];
  const eventEnabled = prefEventKey ? Boolean((preferences.events as Record<string, boolean>)[prefEventKey]) : true;

  return eventEnabled;
}

function isDuplicate(userId: number, event: DeviceNotificationEvent) {
  cleanupOldEventKeys();
  const key = `${userId}:` + (event.dedupeKey || `${event.provider}:${event.kind || 'info'}:${event.code || 'generic'}:${event.sessionId || 'none'}`);
  if (recentEventKeys.has(key)) {
    return true;
  }
  recentEventKeys.set(key, Date.now());
  return false;
}

/** Used by Providers, Settings and notification routes to describe one lifecycle occurrence. */
export function createNotificationEvent({
  provider,
  sessionId = null,
  kind = 'info',
  code = 'generic.info',
  meta = {},
  severity = 'info',
  dedupeKey = null,
  requiresUserAction = false
}: Omit<DeviceNotificationEvent, 'code'> & { code?: string }): DeviceNotificationEvent {
  return {
    provider,
    sessionId,
    kind,
    code,
    meta,
    severity,
    requiresUserAction,
    dedupeKey,
    createdAt: new Date().toISOString()
  };
}

function normalizeErrorMessage(error: unknown): string {
  if (typeof error === 'string') {
    return error;
  }

  if (error && 'message' in Object(error) && typeof (error as Error).message === 'string') {
    return (error as Error).message;
  }

  if (error == null) {
    return 'Unknown error';
  }

  return String(error);
}

function normalizeSessionName(sessionName: unknown): string | null {
  if (typeof sessionName !== 'string') {
    return null;
  }

  const normalized = sessionName.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return null;
  }

  return normalized.length > 80 ? `${normalized.slice(0, 77)}...` : normalized;
}

function rowMatchesProvider(row: ReturnType<typeof sessionsDb.getSessionById>, provider: string) {
  return row && (!provider || row.provider === provider);
}

function resolveSessionRow(sessionId: string | null | undefined, provider: string) {
  if (!sessionId) {
    return null;
  }

  const appSessionRow = sessionsDb.getSessionById(sessionId);
  if (rowMatchesProvider(appSessionRow, provider)) {
    return appSessionRow;
  }

  const providerSessionRow = sessionsDb.getSessionByProviderSessionId(sessionId);
  if (rowMatchesProvider(providerSessionRow, provider)) {
    return providerSessionRow;
  }

  return null;
}

function normalizeNotificationSession(event: DeviceNotificationEvent): DeviceNotificationEvent {
  if (!event?.sessionId || !event.provider || event.provider === 'system') {
    return event;
  }

  const row = resolveSessionRow(event.sessionId, event.provider);
  if (!row || row.session_id === event.sessionId) {
    return event;
  }

  return {
    ...event,
    sessionId: row.session_id
  };
}

function resolveSessionName(event: DeviceNotificationEvent): string | null {
  const explicitSessionName = normalizeSessionName(event.meta?.sessionName);
  if (explicitSessionName) {
    return explicitSessionName;
  }

  if (!event.sessionId || !event.provider) {
    return null;
  }

  return normalizeSessionName(sessionsDb.getSessionName(event.sessionId, event.provider));
}

/** Used by all delivery channels and tests to produce a canonical, named conversation notification. */
export function buildNotificationPayload(event: DeviceNotificationEvent): DeviceNotificationPayload {
  const normalizedEvent = normalizeNotificationSession(event);
  const CODE_MAP: Record<string, string> = {
    'permission.required': normalizedEvent.meta?.toolName
      ? `Action Required: Tool "${normalizedEvent.meta.toolName}" needs approval`
      : 'Action Required: A tool needs your approval',
    'run.stopped': normalizedEvent.meta?.stopReason === 'completed' ? 'Task completed' : `Task ended: ${normalizedEvent.meta?.stopReason || 'stopped'}`,
    'notification.test': 'Notification test: task alerts are connected',
    'run.background_completed': 'Background work finished',
    'run.failed': normalizedEvent.meta?.error ? `Run Failed: ${normalizedEvent.meta.error}` : 'Run Failed: The run encountered an error',
    'agent.notification': normalizedEvent.meta?.message ? String(normalizedEvent.meta.message) : 'You have a new notification',
    'push.enabled': 'Push notifications are now enabled!'
  };
  const providerLabel = PROVIDER_LABELS[normalizedEvent.provider] || 'Assistant';
  const sessionName = resolveSessionName(normalizedEvent);
  const message = CODE_MAP[normalizedEvent.code] || 'You have a new notification';

  return {
    title: sessionName || 'CloudCLI',
    body: `${providerLabel}: ${message}`.slice(0, 500),
    data: {
      sessionId: normalizedEvent.sessionId || null,
      code: normalizedEvent.code,
      provider: normalizedEvent.provider || null,
      sessionName,
      tag: `${normalizedEvent.provider || 'assistant'}:${normalizedEvent.sessionId || 'none'}:${normalizedEvent.code}`
    }
  };
}

function sendWebPushPayload(userId: number, payload: DeviceNotificationPayload): Promise<unknown> {
  const subscriptions = pushSubscriptionsDb.getSubscriptions(userId);
  if (!subscriptions.length) return Promise.resolve();

  const serializedPayload = JSON.stringify(payload);
  return Promise.allSettled(
    subscriptions.map((sub) =>
      webPush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: {
            p256dh: sub.keys_p256dh,
            auth: sub.keys_auth
          }
        },
        serializedPayload
      )
    )
  ).then((results) => {
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const statusCode = result.reason?.statusCode;
        if (statusCode === 410 || statusCode === 404) {
          pushSubscriptionsDb.removeSubscription(subscriptions[index].endpoint);
        }
      }
    });
  });
}

const notificationChannels: Array<{ id: string; isEnabled: (preferences: ReturnType<typeof notificationPreferencesDb.getPreferences>) => boolean; send: (input: { userId: number; payload: DeviceNotificationPayload }) => unknown }> = [
  {
    id: 'webPush',
    // TODO: Web push still uses push_subscriptions. Do not remove that table until
    // browser push subscriptions are migrated into notification_channel_endpoints.
    isEnabled: (preferences) => Boolean(preferences?.channels?.webPush),
    send: ({ userId, payload }) => sendWebPushPayload(userId, payload)
  },
  {
    id: 'desktop',
    isEnabled: (preferences) => Boolean(preferences?.channels?.desktop),
    send: ({ userId, payload }) => sendDesktopNotificationToClients(userId, payload)
  }
];

/** Used by provider runtimes, terminal observers and settings to deliver opted-in events with per-user deduplication. */
export async function notifyUserIfEnabled({ userId, event }: { userId: number | string | null | undefined; event: DeviceNotificationEvent }): Promise<void> {
  const recipient = Number(userId);
  if (!Number.isInteger(recipient) || recipient <= 0 || !event) return;
  const normalizedEvent = normalizeNotificationSession(event);
  const preferences = notificationPreferencesDb.getPreferences(recipient);
  if (!isNotificationEventEnabled(preferences, normalizedEvent)) return;
  if (!preferences.channels.webPush && !preferences.channels.desktop && !preferences.channels.android) return;
  if (isDuplicate(recipient, normalizedEvent)) return;
  const payload = buildNotificationPayload(normalizedEvent);
  if (!appendNotificationFeed(recipient, payload, normalizedEvent.dedupeKey)) return;
  await Promise.allSettled(notificationChannels.filter((channel) => channel.isEnabled(preferences)).map(async (channel) => {
    try { await channel.send({ userId: recipient, payload }); }
    catch (error) { console.error(`Notification channel "${channel.id}" send error:`, error instanceof Error ? error.message : 'Delivery failed'); }
  }));
}

/** Used by Providers to report a completed or explicitly stopped turn. */
export function notifyRunStopped({ userId, provider, sessionId = null, stopReason = 'completed', sessionName = null }: { userId: number | string | null; provider: string; sessionId?: string | null; stopReason?: string; sessionName?: string | null }) {
  void notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'stop',
      code: 'run.stopped',
      meta: { stopReason, sessionName },
      severity: 'info',
      dedupeKey: `${provider}:run:stop:${sessionId || 'none'}:${stopReason}`
    })
  });
}

/**
 * Reports background work that finished after its turn had already completed.
 *
 * Uses the `stop` kind so it rides the existing "run stopped" preference rather
 * than needing a new opt-in that would default to off. No explicit dedupeKey, so
 * the default composite key collapses repeats inside the dedupe window.
 */
export function notifyBackgroundWorkCompleted({ userId, provider, sessionId = null, sessionName = null }: { userId: number | string | null; provider: string; sessionId?: string | null; sessionName?: string | null }) {
  void notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'stop',
      code: 'run.background_completed',
      meta: { sessionName },
      severity: 'info'
    })
  });
}

/** Used by Providers to report a failed turn. */
export function notifyRunFailed({ userId, provider, sessionId = null, error, sessionName = null }: { userId: number | string | null; provider: string; sessionId?: string | null; error: unknown; sessionName?: string | null }) {
  const errorMessage = normalizeErrorMessage(error);

  void notifyUserIfEnabled({
    userId,
    event: createNotificationEvent({
      provider,
      sessionId,
      kind: 'error',
      code: 'run.failed',
      meta: { error: errorMessage, sessionName },
      severity: 'error',
      dedupeKey: `${provider}:run:error:${sessionId || 'none'}:${errorMessage}`
    })
  });
}
