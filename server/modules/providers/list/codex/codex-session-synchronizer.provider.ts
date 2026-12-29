import { realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import {
  extractFirstValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

import { CodexSessionNames } from './codex-session-names.service.js';

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
};

/**
 * Session indexer for Codex transcript artifacts.
 */
export class CodexSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'codex' as const;
  private readonly codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  private readonly names = new CodexSessionNames();

  /**
   * Scans ~/.codex/sessions and upserts discovered sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    const index = await this.names.read();
    // A resumed thread keeps its original rollout and birth time. Only recover
    // known active rows so a scan cannot resurrect archived or deleted sessions.
    const indexedTimes = new Map<string, number>();
    if (since) {
      for (const row of sessionsDb.getAllSessions()) {
        if (row.provider === this.provider && row.jsonl_path) {
          indexedTimes.set(row.jsonl_path, Date.parse(row.updated_at));
        }
      }
    }
    const files = await findFilesRecursivelyCreatedAfter(
      path.join(this.codexHome, 'sessions'),
      '.jsonl',
      since ?? null,
      [],
      indexedTimes,
    );

    let processed = 0;
    for (const filePath of files) {
      const parsed = await this.processSessionFile(filePath, index.names);
      if (!parsed) {
        continue;
      }

      const timestamps = await readFileTimestamps(filePath);
      sessionsDb.createSession(
        parsed.sessionId,
        this.provider,
        parsed.projectPath,
        parsed.sessionName,
        timestamps.createdAt,
        timestamps.updatedAt,
        filePath
      );
      processed += 1;
    }

    // Names may change without touching the rollout or the incremental scan cursor.
    await this.names.synchronize(index);
    return processed;
  }

  /**
   * Parses and upserts one Codex session JSONL file.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith('.jsonl')) {
      return null;
    }

    const index = await this.names.read();
    const parsed = await this.processSessionFile(filePath, index.names);
    if (!parsed) {
      return null;
    }

    const timestamps = await readFileTimestamps(filePath);
    const sessionId = sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath
    );
    // The caller broadcasts this row only. Leave other titles to the metadata
    // watcher, which broadcasts every row it changes.
    await this.names.synchronizeOne(sessionId, index);
    return sessionId;
  }

  /**
   * Extracts session metadata from one Codex JSONL session file.
   */
  private async processSessionFile(
    filePath: string,
    nameMap: Map<string, string>
  ): Promise<ParsedSession | null> {
    const parsed = await extractFirstValidJsonlData(filePath, (rawData) => {
      const data = rawData as Record<string, unknown>;
      const payload = data.payload as Record<string, unknown> | undefined;
      const sessionId = typeof payload?.id === 'string' ? payload.id : undefined;
      const projectPath = typeof payload?.cwd === 'string' ? payload.cwd : undefined;

      if (!sessionId || !projectPath) {
        return null;
      }

      return {
        sessionId,
        projectPath,
        terminalAppSessionId: typeof payload?.originator === 'string' && payload.originator.startsWith('cloudcli-terminal:')
          ? payload.originator.slice('cloudcli-terminal:'.length) : null,
        isSubagent: payload ? this.isSubagentSessionMeta(payload) : false,
      };
    });

    if (!parsed || parsed.isSubagent) {
      return null;
    }

    // Do not rebind a transcript that the user already rewound away from.
    if (sessionsDb.isProviderSessionSuperseded(parsed.sessionId, this.provider)) {
      return null;
    }

    let projectPath = parsed.projectPath;
    if (parsed.terminalAppSessionId) {
      const appSession = sessionsDb.getSessionById(parsed.terminalAppSessionId);
      const appProject = appSession?.project_path;
      if (appSession?.provider === this.provider && appProject) {
        const sameProject = path.resolve(appProject) === path.resolve(parsed.projectPath)
          || await Promise.all([realpath(appProject), realpath(parsed.projectPath)])
            .then(([appPath, nativePath]) => appPath === nativePath, () => false);
        if (sameProject) {
          const nativeId = appSession.provider_session_id;
          const placeholder = nativeId === appSession.session_id && !appSession.jsonl_path;
          if (!appSession.isArchived && (!nativeId || placeholder)) {
            sessionsDb.assignProviderSessionId(appSession.session_id, parsed.sessionId);
          }
          // Keep the app path: it is part of the existing retained terminal's key.
          if (!nativeId || placeholder || nativeId === parsed.sessionId) projectPath = appProject;
        }
      }
    }

    const existingSession = sessionsDb.getSessionByProviderSessionId(parsed.sessionId)
      ?? sessionsDb.getSessionById(parsed.sessionId);
    return {
      ...parsed,
      projectPath,
      sessionName: nameMap.get(parsed.sessionId) || existingSession?.custom_name || 'Untitled Codex Session',
    };
  }

  /**
   * Returns true when a session_meta payload belongs to a Codex sub-agent
   * thread (Codex >=0.144 collaboration spawn_agent, review, compact, etc.).
   * Sub-agent rollouts live in the same sessions tree as user sessions, so
   * they must be skipped here to stay out of the sidebar — the Codex
   * equivalent of the Claude synchronizer's subagent transcript skip.
   * Top-level sessions carry thread_source "user" and a string source
   * ("exec"/"cli"); sub-agents carry thread_source "subagent" and an object
   * source keyed by "subagent".
   */
  private isSubagentSessionMeta(payload: Record<string, unknown>): boolean {
    if (payload.thread_source === 'subagent') {
      return true;
    }

    const source = payload.source;
    return typeof source === 'object' && source !== null && 'subagent' in source;
  }

}
