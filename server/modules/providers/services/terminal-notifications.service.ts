import { notificationPreferencesDb, sessionsDb } from '@/modules/database/index.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/index.js';
import { isAgentTerminalActive } from '@/modules/websocket/index.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { readTerminalActivity } from '@/modules/providers/services/terminal-activity.service.js';

const observedActive = new Set<string>();

/** Used by Android task snapshots to recheck native turns observed by the filesystem watcher. */
export async function listObservedTerminalActivity() {
  const states = await Promise.all([...observedActive].map(async (sessionId) => {
    try {
      const activity = await sessionsService.getTerminalActivity(sessionId);
      if (activity.state === 'running' || activity.state === 'action_required') {
        return { sessionId, startedAt: activity.startedAt, waiting: activity.state === 'action_required' };
      }
    } catch { /* The session can disappear or be archived between reads. */ }
    observedActive.delete(sessionId);
    return null;
  }));
  return states.filter((state) => state !== null);
}

/** Used by the watcher and isolated tests to publish native CLI lifecycle evidence independently of open browser pages. */
export function createTerminalNotificationObserver(dependencies = {
  session: (id: string) => sessionsDb.getSessionById(id) ?? sessionsDb.getSessionByProviderSessionId(id),
  active: isAgentTerminalActive,
  activity: readTerminalActivity,
  recipients: () => notificationPreferencesDb.getEnabledUserIds(),
  notify: notifyUserIfEnabled,
}, startedAt = Date.now(), onState?: (sessionId: string, active: boolean) => void) {
  return async (sessionId: string): Promise<void> => {
    const session = dependencies.session(sessionId);
    if (!session?.jsonl_path || !session.project_path || session.isArchived
      || !dependencies.active(session.project_path, session.provider, session.session_id)) return;
    const activity = await dependencies.activity({ provider: session.provider, jsonlPath: session.jsonl_path, terminalActive: true, submittedAt: null });
    onState?.(session.session_id, activity.state === 'running' || activity.state === 'action_required');
    const codes: Record<string, { code: string; kind: string }> = {
      completed: { code: 'run.stopped', kind: 'stop' },
      interrupted: { code: 'run.stopped', kind: 'stop' },
      failed: { code: 'run.failed', kind: 'error' },
      action_required: { code: 'permission.required', kind: 'action_required' },
    };
    const change = codes[activity.state];
    // Initial indexing/restarts must not re-announce old completions. Durable
    // per-user feed keys suppress repeated observations of the same occurrence.
    if (!change || activity.updatedAt === null || activity.updatedAt < startedAt) return;
    const event = createNotificationEvent({ provider: session.provider, sessionId: session.session_id,
      ...change, requiresUserAction: activity.state === 'action_required',
      dedupeKey: `terminal:${session.session_id}:${activity.state}:${activity.updatedAt}`,
      meta: { sessionName: session.custom_name, stopReason: activity.state, error: activity.state === 'failed' ? 'Task failed' : undefined },
    });
    await Promise.allSettled(dependencies.recipients().map((userId) => dependencies.notify({ userId, event })));
  };
}

/** Used by the provider filesystem watcher; continues observing when all clients are closed. */
export const observeTerminalNotification = createTerminalNotificationObserver(undefined, Date.now(), (sessionId, active) => {
  observedActive.delete(sessionId);
  if (!active) return;
  observedActive.add(sessionId);
  if (observedActive.size > 64) observedActive.delete(observedActive.values().next().value!);
});
