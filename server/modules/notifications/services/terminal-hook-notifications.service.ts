import { lstat, mkdir, readFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import chokidar from 'chokidar';

import { notificationPreferencesDb, sessionsDb } from '@/modules/database/index.js';
import { isAgentTerminalActive } from '@/modules/websocket/index.js';
import { createNotificationEvent, notifyUserIfEnabled } from '@/modules/notifications/services/notification-orchestrator.service.js';

const signalRoot = path.join(os.homedir(), '.cloudcli', 'notification-signals');

/** Used by the hook watcher to consume explicit CLI permission/elicitation signals; no screen-text or tool-call guessing is involved. */
export async function consumeTerminalNotificationSignal(file: string, root = signalRoot): Promise<void> {
  if (path.dirname(path.resolve(file)) !== path.resolve(root) || !/^[\da-f-]{36}\.json$/i.test(path.basename(file))) return;
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 16 * 1024) return;
  try {
    const signal = JSON.parse(await readFile(file, 'utf8'));
    if (!signal || typeof signal.sessionId !== 'string' || !['permission_prompt', 'elicitation_dialog'].includes(signal.type)
      || !Number.isFinite(signal.at) || signal.at < Date.now() - 60_000 || signal.at > Date.now() + 5000) return;
    const session = sessionsDb.getSessionById(signal.sessionId) ?? sessionsDb.getSessionByProviderSessionId(signal.sessionId);
    if (!session || session.provider !== 'claude' || !session.project_path || session.isArchived
      || !isAgentTerminalActive(session.project_path, session.provider, session.session_id)) return;
    const event = createNotificationEvent({ provider: 'claude', sessionId: session.session_id, kind: 'action_required', code: 'permission.required',
      requiresUserAction: true, dedupeKey: `terminal:${session.session_id}:permission:${signal.id}`,
      meta: { sessionName: session.custom_name },
    });
    await Promise.allSettled(notificationPreferencesDb.getEnabledUserIds().map((userId) => notifyUserIfEnabled({ userId, event })));
  } finally { await unlink(file).catch(() => {}); }
}

/** Used by provider watcher startup to listen for native Claude notification hooks while browser pages are closed. */
export async function initializeTerminalNotificationHooks() {
  await mkdir(signalRoot, { recursive: true, mode: 0o700 });
  const watcher = chokidar.watch(signalRoot, { depth: 0, ignoreInitial: false, followSymlinks: false });
  watcher.on('add', (file) => { void consumeTerminalNotificationSignal(file).catch(() => { /* An invalid/expired signal must not affect session watching. */ }); });
  return watcher;
}
