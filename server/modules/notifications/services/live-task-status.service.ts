import { sessionsDb } from '@/modules/database/index.js';
import { listObservedTerminalActivity, providerRuntimeService, sessionsService } from '@/modules/providers/index.js';
import { isWorkspaceSessionVisible } from '@/shared/utils.js';

/** Used by the Android feed route to summarize active work without transferring prompts or tool arguments. */
export async function readLiveTaskStatus() {
  const running = await sessionsService.listRunningSessions();
  const entries = new Map(running.map(({ sessionId, startedAt }) => [sessionId, {
    sessionId, startedAt: startedAt || null,
    waiting: providerRuntimeService.getPendingApprovalsForSession(sessionId).length > 0,
  }]));
  for (const native of await listObservedTerminalActivity()) {
    entries.set(native.sessionId, native);
  }

  const visible = [...entries.values()].flatMap((entry) => {
    const session = sessionsDb.getSessionById(entry.sessionId);
    if (!session || session.isArchived || !isWorkspaceSessionVisible(session.provider, session.project_path, session.agent_id)) return [];
    return [{ ...entry, title: session.custom_name?.trim().slice(0, 120) || 'CloudCLI' }];
  });

  visible.sort((left, right) => Number(right.waiting) - Number(left.waiting)
    || (right.startedAt ?? 0) - (left.startedAt ?? 0));

  return { count: visible.length, task: visible[0] ?? null, serverTime: Date.now() };
}
