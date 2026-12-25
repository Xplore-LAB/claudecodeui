// Claude Notification hook: retain only event identity, never tool inputs or prompts.
import { mkdir, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** CLI entrypoint and isolated hook tests use this metadata-only signal writer. */
export async function writeTerminalNotificationSignal(event, root = process.env.CLOUDCLI_NOTIFICATION_SIGNAL_DIR || path.join(os.homedir(), '.cloudcli', 'notification-signals')) {
  if (event.hook_event_name !== 'Notification' || !['permission_prompt', 'elicitation_dialog'].includes(event.notification_type)
    || typeof event.session_id !== 'string' || !/^[\w-]{1,128}$/.test(event.session_id)) return false;
  await mkdir(root, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const temporary = path.join(root, `${id}.tmp`);
  await writeFile(temporary, JSON.stringify({ id, sessionId: event.session_id, type: event.notification_type, at: Date.now() }), { mode: 0o600 });
  await rename(temporary, path.join(root, `${id}.json`));
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = '';
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > 128 * 1024) process.exit(0);
    }
    await writeTerminalNotificationSignal(JSON.parse(input));
  } catch { /* Notification transport must never change a CLI permission decision. */ }
}
