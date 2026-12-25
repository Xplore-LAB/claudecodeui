import os from 'node:os';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';

import Database from 'better-sqlite3';

import { sessionsDb } from '@/modules/database/index.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { isCodexPlaceholderTitle } from '@/shared/utils.js';

/** Native Codex title reader shared by its synchronizer and metadata watcher. */
export class CodexSessionNames {
  private readonly codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

  /** Reads native names without rewriting, summarizing or truncating their text. */
  async read() {
    const names = new Map<string, string>();
    const explicit = new Set<string>();
    try {
      const content = await readFile(path.join(this.codexHome, 'session_index.jsonl'), 'utf8');
      for (const line of content.split(/\r?\n/)) {
        try {
          const row = JSON.parse(line);
          // Codex appends renames; the last complete entry is authoritative.
          if (typeof row.id === 'string' && typeof row.thread_name === 'string' && row.thread_name.trim()) {
            names.set(row.id, row.thread_name);
            explicit.add(row.id);
          }
        } catch { /* A partially written line must not hide later valid entries. */ }
      }
    } catch { /* Older installs may have no legacy index. */ }

    let database: Database.Database | undefined;
    try {
      const files = (await readdir(this.codexHome))
        .filter((file) => /^state_\d+\.sqlite$/.test(file))
        .sort((left, right) => Number(right.match(/\d+/)?.[0]) - Number(left.match(/\d+/)?.[0]));
      if (!files[0]) return { names, explicit };
      database = new Database(path.join(this.codexHome, files[0]), { readonly: true, fileMustExist: true });
      const columns = database.prepare('PRAGMA table_info(threads)').all() as Array<{ name: string }>;
      const fields = new Set(columns.map((column) => column.name));
      if (!fields.has('id') || !fields.has('title')) return { names, explicit };
      const rows = database.prepare(`SELECT id, title, ${fields.has('name') ? 'name' : 'NULL AS name'} FROM threads`).all() as Array<{
        id: string; title: string | null; name: string | null;
      }>;
      for (const row of rows) {
        // Current Codex stores explicit names in `name`; `title` is its native
        // fallback for an unnamed thread. The JSONL index supports older versions.
        if (row.name?.trim()) explicit.add(row.id);
        const name = row.name?.trim() ? row.name : names.get(row.id) || row.title;
        if (name?.trim()) names.set(row.id, name);
      }
    } catch { /* A missing, locked or older native database leaves the index usable. */ }
    finally { database?.close(); }
    return { names, explicit };
  }

  /** Reconcile one native update, never treating a first-prompt fallback as a user rename. */
  async synchronizeOne(sessionId: string, index: Awaited<ReturnType<CodexSessionNames['read']>>): Promise<boolean> {
    const session = sessionsDb.getSessionById(sessionId);
    const id = session?.provider_session_id;
    if (!session || !id || session.provider !== 'codex') return false;
    const name = index.names.get(id);
    if (session.title_origin === 'unbound' && session.custom_name) {
      // A user may rename an empty terminal before its native thread is allocated.
      try {
        await codexAppServer.setThreadName(id, session.custom_name);
        return sessionsDb.finishDeferredRename(sessionId, id, session.custom_name);
      } catch {
        return false;
      }
    }
    if (!name) return false;
    const explicitName = index.explicit.has(id) && !isCodexPlaceholderTitle(name);
    const settled = session.title_origin === 'manual' || session.title_origin === 'generated';
    if (settled && !explicitName) return false;
    const adoptNativeTitle = session.title_origin === 'pending' && explicitName;
    if (!adoptNativeTitle && name === session.custom_name) return false;
    return sessionsDb.updateSessionCustomName(sessionId, name, settled || adoptNativeTitle);
  }

  /** Updates existing CloudCLI rows, including unchanged rollouts and app-id mappings. */
  async synchronize(index?: Awaited<ReturnType<CodexSessionNames['read']>>): Promise<string[]> {
    const titles = index ?? await this.read();
    const updated: string[] = [];
    for (const session of [...sessionsDb.getAllSessions(), ...sessionsDb.getArchivedSessions()]) {
      if (session.provider !== 'codex' || !session.provider_session_id) continue;
      if (session.title_origin !== 'unbound' && session.title_origin !== 'pending'
        && titles.names.get(session.provider_session_id) === session.custom_name) continue;
      if (await this.synchronizeOne(session.session_id, titles)) updated.push(session.session_id);
    }
    return updated;
  }
}
