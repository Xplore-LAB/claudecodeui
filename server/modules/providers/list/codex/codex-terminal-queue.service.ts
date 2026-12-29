import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { readObjectRecord, stripCloudCliMetadataContext } from '@/shared/utils.js';

// A poll must not launch a second CLI every second. Writes always go through
// Codex's own protocol, including its revision and change notifications.
function snapshot<T>(read: (db: Database.Database) => T): T | undefined {
  let db: Database.Database | undefined;
  try {
    const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
    db = new Database(path.join(home, 'queue_1.sqlite'), { readonly: true, fileMustExist: true, timeout: 40 });
    return read(db);
  } catch {
    // Missing or incompatible queue storage must not take down normal chat.
    return undefined;
  } finally { db?.close(); }
}

/** Used by the project activity poll to obtain only pending counts, including suspended sessions. */
export function codexQueueCounts() {
  return snapshot(db => {
    const rows = db.prepare('SELECT thread_id, count(*) AS n FROM queued_items GROUP BY thread_id').all() as Array<{ thread_id: string; n: number }>;
    return new Map(rows.map(row => [row.thread_id, row.n]));
  });
}

/** Used by the selected terminal's activity poll. Never expose prompt metadata or inline media. */
export function codexQueuePreview(threadId: string) {
  return snapshot(db => {
    const rows = db.prepare('SELECT id, payload_json FROM queued_items WHERE thread_id = ? ORDER BY queue_order').all(threadId) as Array<{ id: string; payload_json: string }>;
    return rows.map(row => {
      let preview = '';
      try {
        const parts = readObjectRecord(JSON.parse(row.payload_json)?.UserInput)?.content;
        if (Array.isArray(parts)) {
          const text = parts.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join(' ');
          preview = stripCloudCliMetadataContext(text).replace(/\s+/g, ' ').slice(0, 240);
        }
      } catch { /* Keep the native ID so unknown item formats still occupy their place. */ }
      return { id: row.id, preview };
    });
  });
}
