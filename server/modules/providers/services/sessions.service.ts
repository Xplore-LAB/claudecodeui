import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { appConfigDb, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { broadcastSessionUpserted, chatRunRegistry, interruptAgentTerminal, isAgentTerminalActive, getAgentTerminalSubmission, readAgentTerminalSnapshot, readActiveAgentTerminalLookup, reconnectCodexTerminal, resolveConversationAgent, sendAgentTerminalMessage, switchAgentTerminalModel } from '@/modules/websocket/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { codexAccountsService } from '@/modules/providers/services/codex-accounts.service.js';
import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import { codexQueueCounts, codexQueuePreview } from '@/modules/providers/list/codex/codex-terminal-queue.service.js';
import { listBusyClaudeCliSessions } from '@/modules/providers/services/claude-cli-liveness.service.js';
import { sessionHistoryCache } from '@/modules/providers/services/session-history-cache.service.js';
import { terminalResources } from '@/modules/providers/services/terminal-resources.service.js';
import { readTerminalActivity } from '@/modules/providers/services/terminal-activity.service.js';
import { deliverTerminalMessageOnce } from '@/modules/providers/services/terminal-message-receipts.service.js';
import { buildTerminalAttachmentPrompt } from '@/modules/providers/services/terminal-attachments.service.js';
import type {
  BackgroundTaskSummary,
  FetchHistoryOptions,
  FetchHistoryResult,
  LLMProvider,
  NormalizedMessage,
  WorkflowAgentActivity,
} from '@/shared/types.js';
import { AppError, getExplicitIntelligentUiRequest, getWorkspaceDisplayScope, isWorkspaceProjectVisible, isWorkspaceSessionVisible, MAX_TERMINAL_MESSAGE_BYTES, sliceTailPage, stripCloudCliMetadataContext, withIntelligentUiHint } from '@/shared/utils.js';

/**
 * One session the running-sessions poll reports as busy.
 *
 * A chat run in progress is listed as before. A session whose turn has ended
 * but whose background tasks are still outstanding is listed with
 * `background: true` and `canInterrupt: false`: the composer stays usable
 * (the runtime accepts a new turn while the work runs) and there is no run to
 * abort — a task is stopped by id through `chat.stop-task` instead. `tasks`
 * rides along on both kinds whenever the session has any.
 *
 * A turn driven outside CloudCLI — the Claude CLI in the Shell view, or a
 * terminal the user opened themselves — is listed the same way, with
 * `canInterrupt: false` because there is no run here to abort, and a
 * `statusText` saying where the work is happening.
 */
type RunningSessionEntry = {
  sessionId: string;
  provider: LLMProvider;
  startedAt: number;
  lastSeq: number;
  background?: true;
  canInterrupt?: false;
  statusText?: string;
  tasks?: BackgroundTaskSummary[];
};

type CreateAppSessionResult = {
  sessionId: string;
  provider: LLMProvider;
  projectPath: string;
  sessionName: string;
  agentId?: string;
};

type ArchivedSessionListItem = {
  sessionId: string;
  provider: LLMProvider;
  /** Identifies the configured agent for ACP conversations. */
  agentId?: string;
  projectId: string | null;
  projectPath: string | null;
  projectDisplayName: string;
  sessionTitle: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isProjectArchived: boolean;
};

type RecentSessionListItem = Pick<
  ArchivedSessionListItem,
  'sessionId' | 'provider' | 'agentId' | 'projectId' | 'projectDisplayName' | 'sessionTitle' | 'lastActivity'
> & { recentTopic?: string };

type RecentSessionsPage = {
  conversations: RecentSessionListItem[];
  total: number;
  hasMore: boolean;
};

type SessionDetails = {
  /** Canonical app-facing session id (may differ from the looked-up id when a provider-native id was given). */
  sessionId: string;
  provider: LLMProvider;
  agentId?: string;
  summary: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastActivity: string | null;
  isArchived: boolean;
  canRestoreInWorkspace: boolean;
  terminalActive: boolean;
  terminalSleeping?: boolean;
  /** A native record exists; a pending Codex row must still start via its CLI. */
  nativeSessionReady: boolean;
  project: {
    projectId: string;
    path: string;
    fullPath: string;
    displayName: string;
    isStarred: boolean;
    isArchived: boolean;
  } | null;
};

const MAX_CLOUDCLI_SESSION_NAME_WORDS = 4;
const QUESTION_CONTEXT_ROWS = 48;

function isQuestionMessage(message: NormalizedMessage): boolean {
  return message.kind === 'text' && message.role === 'user' && !message.isLocalCommand
    && !message.isLocalCommandStdout && !message.isCompactSummary;
}

function buildCloudCliSessionName(initialMessage: string): string {
  const words = stripCloudCliMetadataContext(initialMessage).split(/\s+/).filter(Boolean);
  return words.slice(0, MAX_CLOUDCLI_SESSION_NAME_WORDS).join(' ') || 'Untitled Session';
}

function readSessionTerminalActivity(
  session: NonNullable<ReturnType<typeof sessionsDb.getSessionById>>,
  projectPath: string,
  terminalActive: boolean,
) {
  const persistedSubmission = Number(appConfigDb.get(`terminal-submission:${session.session_id}`));
  const memorySubmission = getAgentTerminalSubmission(projectPath, session.provider, session.session_id);
  const submittedAt = Math.max(memorySubmission ?? 0, Number.isFinite(persistedSubmission) ? persistedSubmission : 0) || null;
  return readTerminalActivity({
    provider: session.provider, jsonlPath: session.jsonl_path, terminalActive, submittedAt,
  });
}

function resolveCodexTerminalSession(sessionId: string) {
  const session = sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
  if (!session || session.isArchived || !session.project_path) {
    throw new AppError('Session was not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
  }
  if (session.provider !== 'codex') {
    throw new AppError('Direct terminal model selection is available for Codex sessions.', {
      code: 'TERMINAL_MODEL_UNSUPPORTED', statusCode: 409,
    });
  }
  return { session, projectPath: session.project_path };
}

/**
 * Removes one file if it exists.
 */
async function removeFileIfExists(filePath: string): Promise<boolean> {
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

/**
 * Archive rows need a stable project label even when the owning project is not
 * part of the active sidebar payload. This lightweight resolver keeps the
 * archive API self-contained while still matching the project's stored display
 * name when one exists.
 */
function resolveProjectDisplayName(
  projectPath: string | null,
  customProjectName: string | null | undefined,
): string {
  const trimmedCustomName = typeof customProjectName === 'string' ? customProjectName.trim() : '';
  if (trimmedCustomName.length > 0) {
    return trimmedCustomName;
  }

  if (!projectPath) {
    return 'Unknown Project';
  }

  return path.basename(projectPath) || projectPath;
}

/**
 * Application service for provider-backed session message operations.
 *
 * Callers pass a provider id and this service resolves the concrete provider
 * class, keeping normalization/history call sites decoupled from implementation
 * file layout.
 */
export const sessionsService = {
  /**
   * Lists provider ids that can load session history and normalize live messages.
   */
  listProviderIds(): LLMProvider[] {
    return providerRegistry.listProviders().map((provider) => provider.id);
  },

  /**
   * Returns app-facing ids for provider runs that are currently processing,
   * plus every session whose background work outlived its turn.
   *
   * This is intentionally status-only: callers that only need sidebar activity
   * indicators should not attach to chat streams or request replayed messages.
   */
  async listRunningSessions(): Promise<RunningSessionEntry[]> {
    const entries: RunningSessionEntry[] = chatRunRegistry.listRunningRuns();
    const runningById = new Map(entries.map((entry) => [entry.sessionId, entry]));

    for (const provider of providerRegistry.listProviders()) {
      for (const { sessionId, tasks } of provider.runtime.listBackgroundWork?.() ?? []) {
        const running = runningById.get(sessionId);
        if (running) {
          running.tasks = tasks;
          continue;
        }
        entries.push({
          sessionId,
          provider: provider.id,
          startedAt: Math.min(...tasks.map((task) => task.startedAt)),
          // The completed run stays in the registry for a while, and a client
          // that subscribes with its lastSeq replays the tail it missed.
          lastSeq: chatRunRegistry.getRun(sessionId)?.lastSeq ?? 0,
          background: true,
          canInterrupt: false,
          tasks,
        });
      }
    }

    // The chat-run registry only knows about turns CloudCLI drives itself, so
    // without this a session working under the Claude CLI — including one
    // CloudCLI spawned for its own Shell view — looks idle. A session already
    // listed above keeps its richer entry.
    for (const live of await listBusyClaudeCliSessions()) {
      const session = sessionsDb.getSessionByProviderSessionId(live.providerSessionId);
      if (!session || runningById.has(session.session_id)) {
        continue;
      }

      entries.push({
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        startedAt: live.startedAt,
        lastSeq: chatRunRegistry.getRun(session.session_id)?.lastSeq ?? 0,
        // There is no run here to abort: the turn belongs to a CLI process
        // CloudCLI does not own, so it can be reported but not interrupted.
        canInterrupt: false,
        statusText: 'Running in the Claude CLI',
      });
      runningById.set(session.session_id, entries[entries.length - 1]);
    }

    const scope = getWorkspaceDisplayScope();
    if (!scope.root && !scope.provider) return entries;
    return entries.filter((entry) => {
      const session = sessionsDb.getSessionById(entry.sessionId);
      return session && isWorkspaceSessionVisible(session.provider, session.project_path, session.agent_id);
    });
  },

  /** The sidebar poll reports turn outcomes separately from the set of busy terminals. */
  async listTerminalSessionActivity(socket = 'cloudcli') {
    const isLive = await readActiveAgentTerminalLookup(socket);
    const terminalSessionIds: string[] = [];
    const terminalStates: Record<string, string> = {};
    const counts = codexQueueCounts();
    const focusSessions: Array<{ id: string; projectPath: string; summary: string; provider: string; queued: number; progress?: string }> = [];

    const results = await Promise.all(sessionsDb.getAllSessions().map(async (session) => {
      const projectPath = session.project_path;
      const queued = session.provider === 'codex' && session.provider_session_id ? counts?.get(session.provider_session_id) ?? 0 : 0;
      if (!projectPath || !isWorkspaceSessionVisible(session.provider, projectPath, session.agent_id)) return null;
      const live = Boolean(isLive?.(projectPath, session.provider, session.session_id));
      if ((!live && !queued) || projectsDb.getProjectPath(projectPath)?.isArchived) return null;
      const { state, progress } = await readSessionTerminalActivity(session, projectPath, live);
      return { sessionId: session.session_id, state, queued, projectPath, session, progress };
    }));
    for (const result of results) {
      if (!result) continue;
      const { sessionId, state } = result;
      if (result.queued || ['running', 'awaiting', 'action_required'].includes(state)) {
        focusSessions.push({ id: sessionId, projectPath: result.projectPath, summary: result.session.custom_name || '',
          provider: result.session.provider, queued: result.queued, ...(result.progress ? { progress: result.progress } : {}) });
      }
      if (state === 'running' || state === 'awaiting') terminalSessionIds.push(sessionId);
      else if (['action_required', 'completed', 'failed', 'interrupted'].includes(state)) terminalStates[sessionId] = state;
    }
    return { terminalSessionIds, terminalStates, focusSessions };
  },

  /**
   * Returns the active conversation feed in true global activity order.
   */
  listRecentSessions(limit: number, offset: number): RecentSessionsPage {
    const page = sessionsDb.getRecentSessionsPage(limit, offset);
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();
    const conversations = page.sessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        ...(session.agent_id ? { agentId: session.agent_id } : {}),
        projectId: project?.project_id ?? null,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        ...(session.recent_topic ? { recentTopic: session.recent_topic } : {}),
        lastActivity: session.updated_at ?? session.created_at ?? null,
      };
    });

    return {
      conversations,
      total: page.total,
      hasMore: offset + conversations.length < page.total,
    };
  },

  /**
   * Resolves the provider-native session id a runtime needs for resume.
   *
   * Callers hand provider runtimes the stable app session id; the provider
   * CLIs/SDKs only understand their own native id, which lives on the session
   * row. Ids without a row are assumed to be provider-native already (direct
   * API callers that reference sessions the watcher has not indexed yet).
   */
  resolveProviderSessionId(sessionId: string | null | undefined): string | null {
    if (!sessionId) {
      return null;
    }

    const session = sessionsDb.getSessionById(sessionId);
    return session ? session.provider_session_id : sessionId;
  },

  /**
   * Normalizes one provider-native event into frontend session message events.
   */
  normalizeMessage(
    providerName: string,
    raw: unknown,
    sessionId: string | null,
  ): NormalizedMessage[] {
    return providerRegistry.resolveProvider(providerName).sessions.normalizeMessage(raw, sessionId);
  },

  /**
   * Allocates a stable app-facing session id before any provider run happens.
   *
   * This is the entry point of the session gateway: the frontend calls this
   * (via `POST /api/providers/sessions`) when the user starts a brand-new
   * chat, navigates to the returned id immediately, and the id never changes
   * for the lifetime of the conversation. The provider-native id is mapped to
   * this row later, when the provider runtime announces it mid-run. Its title
   * comes directly from the first visible CloudCLI message and is limited to
   * four whole words before any provider-owned storage exists.
   */
  createAppSession(
    provider: LLMProvider,
    projectPath: string,
    initialMessage: string,
    agentId?: string,
  ): CreateAppSessionResult {
    const normalizedProjectPath = projectPath.trim();
    if (!normalizedProjectPath) {
      throw new AppError('projectPath is required.', {
        code: 'PROJECT_PATH_REQUIRED',
        statusCode: 400,
      });
    }
    if (agentId && !isWorkspaceProjectVisible(normalizedProjectPath)) {
      throw new AppError('This project is outside the workspace scope.', { code: 'PROJECT_OUTSIDE_WORKSPACE', statusCode: 400 });
    }
    if (agentId && provider !== 'acp' && agentId !== provider) {
      throw new AppError('The agent does not match the selected provider.', { code: 'INVALID_AGENT', statusCode: 400 });
    }

    const sessionId = randomUUID();
    if (provider === 'acp') {
      const agent = agentId && resolveConversationAgent(agentId);
      if (!agent) throw new AppError('This conversation agent is unavailable on the server.', { code: 'AGENT_UNAVAILABLE', statusCode: 400 });
      const directory = path.join(os.homedir(), '.cloudcli', 'acp-sessions');
      const jsonlPath = path.join(directory, `${sessionId}.jsonl`);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      closeSync(openSync(jsonlPath, 'wx', 0o600));
      const sessionName = initialMessage.trim() ? buildCloudCliSessionName(initialMessage) : `${agent.label} · New conversation`;
      try {
        sessionsDb.createAppSession(sessionId, provider, normalizedProjectPath, sessionName, { agentId: agent.id, jsonlPath });
      } catch (error) {
        unlinkSync(jsonlPath);
        throw error;
      }
      return { sessionId, provider, projectPath: normalizedProjectPath, sessionName, agentId: agent.id };
    }
    const sessionName = buildCloudCliSessionName(initialMessage);
    sessionsDb.createAppSession(sessionId, provider, normalizedProjectPath, sessionName, agentId ? { agentId } : undefined);

    return {
      sessionId,
      provider,
      projectPath: normalizedProjectPath,
      sessionName,
      ...(agentId ? { agentId } : {}),
    };
  },

  /**
   * Branches a session into an independent one containing its conversation up
   * to `upToAnchorId` (the whole thing when omitted).
   *
   * The source is left completely untouched — this is the "try two approaches"
   * action, not a destructive one.
   */
  async forkSessionById(
    sessionId: string,
    options: { upToAnchorId?: string; title?: string } = {},
  ): Promise<CreateAppSessionResult> {
    const source = sessionsDb.getSessionById(sessionId);
    if (!source) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const provider = source.provider as LLMProvider;
    const fork = providerRegistry.resolveProvider(provider).fork;
    if (!fork) {
      throw new AppError(`Sessions cannot be forked for provider "${provider}".`, {
        code: 'FORK_NOT_SUPPORTED',
        statusCode: 409,
      });
    }

    // A session that has never run has no transcript to copy, so there is
    // nothing a fork of it could resume from.
    if (!source.provider_session_id || !source.jsonl_path) {
      throw new AppError('This session has not produced a transcript yet.', {
        code: 'FORK_SOURCE_NOT_READY',
        statusCode: 409,
      });
    }

    const sessionName = options.title?.trim()
      || `${source.custom_name?.trim() || 'Session'} (fork)`;

    const forked = await fork.forkSession({
      providerSessionId: source.provider_session_id,
      jsonlPath: source.jsonl_path,
      projectPath: source.project_path ?? '',
      upToAnchorId: options.upToAnchorId,
      title: sessionName,
    });

    const forkSessionId = randomUUID();
    sessionsDb.createForkedSession({
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      customName: sessionName,
      providerSessionId: forked.providerSessionId,
      jsonlPath: forked.jsonlPath,
      forkedFromSessionId: sessionId,
      // A fork that silently dropped to the catalog default would answer
      // differently from the conversation it was branched from.
      model: source.model,
      effort: source.effort,
    });

    await broadcastSessionUpserted(forkSessionId);

    return {
      sessionId: forkSessionId,
      provider,
      projectPath: source.project_path ?? '',
      sessionName,
    };
  },

  /**
   * Resolves the provider-native id only for an explicit user copy action.
   * Normal session payloads continue to expose only the stable app id.
   */
  getProviderSessionId(sessionId: string): string {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (!session.provider_session_id) {
      throw new AppError('This session ID is not available yet.', {
        code: 'PROVIDER_SESSION_ID_NOT_AVAILABLE',
        statusCode: 409,
      });
    }

    return session.provider_session_id;
  },

  /**
   * Fetches persisted history by app session id.
   *
   * Provider and provider-specific lookup hints are resolved from the indexed
   * session metadata in the database. The provider adapter receives the
   * provider-native session id (the one written into transcripts on disk),
   * and every returned message is remapped back to the app session id so
   * provider ids never reach the frontend.
   */
  /**
   * Resolves where a conversation must resume from so that one already-sent
   * message, and everything after it, is replaced.
   *
   * Returns `null` when the provider cannot do this at all, which is how the
   * chat gateway knows to refuse the request rather than silently sending the
   * edit as a new message at the end of the conversation.
   */
  async resolveEditAnchor(
    sessionId: string,
    anchorId: string,
  ): Promise<{ found: boolean; resumeThroughId: string | null } | null> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = providerRegistry.resolveProvider(session.provider as LLMProvider).sessions;
    if (!sessions.resolveEditAnchor) {
      return null;
    }

    return sessions.resolveEditAnchor(sessionId, anchorId);
  },

  /**
   * Whether editing a message on this session's provider means rewinding it on
   * disk first, rather than handing the anchor to the runtime as a resume
   * option.
   *
   * Answering this without doing anything is the point: the rewind moves the
   * session onto a different provider transcript and cannot be undone, so the
   * gateway has to know which shape the run takes before it commits to one.
   */
  providerRewindsForEdit(sessionId: string): boolean {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    return Boolean(providerRegistry.resolveProvider(session.provider as LLMProvider).sessions.rewindSession);
  },

  /**
   * Rewinds a session on disk so `keepThroughId` is the last row it holds.
   *
   * Only call this once the run is admitted — see `providerRewindsForEdit`.
   */
  async rewindSessionForEdit(sessionId: string, keepThroughId: string | null): Promise<void> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = providerRegistry.resolveProvider(session.provider as LLMProvider).sessions;
    await sessions.rewindSession?.(sessionId, keepThroughId);
  },

  async fetchHistory(
    sessionId: string,
    options: Pick<FetchHistoryOptions, 'limit' | 'offset'> = {},
  ): Promise<FetchHistoryResult> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // App-created sessions that never produced a provider transcript yet
    // (e.g. first message still streaming) simply have no history.
    if (!session.provider_session_id) {
      return {
        messages: [],
        total: 0,
        hasMore: false,
        offset: options.offset ?? 0,
        limit: options.limit ?? null,
      };
    }

    const provider = session.provider as LLMProvider;
    const providerSessions = providerRegistry.resolveProvider(provider).sessions;
    const providerSessionId = session.provider_session_id;
    const projectPath = session.project_path ?? '';
    const requestedLimit = options.limit ?? null;
    const requestedOffset = options.offset ?? 0;

    // Claude and Codex history readers parse `jsonl_path` itself, so a page
    // can be sliced from the stat-validated full-transcript cache instead of
    // re-parsing the whole file per request. Cursor and OpenCode read their
    // messages from elsewhere (store.db / shared SQLite), so that file's stat
    // says nothing about their history — they stay on the direct path.
    const transcriptPath = provider === 'claude' || provider === 'codex' || provider === 'acp'
      ? session.jsonl_path
      : null;
    const fullHistory = await sessionHistoryCache.getFullHistory({
      sessionId,
      transcriptPath,
      loadFull: () => providerSessions.fetchHistory(sessionId, {
        limit: null,
        offset: 0,
        projectPath,
        providerSessionId,
      }),
    });

    let result: FetchHistoryResult;
    if (fullHistory) {
      // Providers slice with this same helper, so a cached page is identical
      // to what a direct `(limit, offset)` read would have returned.
      const { page, hasMore } = sliceTailPage(fullHistory.messages, requestedLimit, Math.max(0, requestedOffset));
      result = {
        ...fullHistory,
        messages: page,
        hasMore,
        offset: requestedOffset,
        limit: requestedLimit,
      };
    } else {
      result = await providerSessions.fetchHistory(sessionId, {
        limit: requestedLimit,
        offset: requestedOffset,
        projectPath,
        providerSessionId,
      });
    }

    return {
      ...result,
      messages: result.messages.map((message) => ({
        ...message,
        sessionId,
      })),
    };
  },

  /** Returns short user prompts for the outline without sending conversation bodies or attachments. */
  async listQuestions(sessionId: string): Promise<Array<{ timestamp: string; summary: string }>> {
    const { messages } = await sessionsService.fetchHistory(sessionId);
    return messages.flatMap((message) => {
      if (!isQuestionMessage(message)) return [];
      const content = message.displayText ?? message.content ?? '';
      const summary = stripCloudCliMetadataContext(content).replace(/\s+/g, ' ').trim();
      if (summary.startsWith('[dsh-ui reply]')) return [];
      const hasAttachments = (Array.isArray(message.images) && message.images.length > 0)
        || (Array.isArray(message.files) && message.files.length > 0) || /<(?:images|files)_input\b/.test(content);
      if (!summary && !hasAttachments) return [];
      return [{ timestamp: message.timestamp, summary: summary.slice(0, 180) }];
    });
  },

  /** Reads one bounded transcript window around a prompt, including nearby responses and tool rows. */
  async fetchQuestionContext(sessionId: string, timestamp: string): Promise<NormalizedMessage[]> {
    const { messages } = await sessionsService.fetchHistory(sessionId);
    const index = messages.findIndex((message) => message.timestamp === timestamp && isQuestionMessage(message));
    if (index < 0) {
      throw new AppError('Question not found in this session.', { code: 'SESSION_QUESTION_NOT_FOUND', statusCode: 404 });
    }
    const start = Math.max(0, index - Math.floor(QUESTION_CONTEXT_ROWS / 4));
    return messages.slice(start, start + QUESTION_CONTEXT_ROWS);
  },

  /**
   * Reads what one agent of a workflow run did, for the card that opened it.
   *
   * Not found covers both a provider that spawns no workflow agents and a run
   * that left no transcript for this agent: either way there is nothing to
   * show, and the card says so in one line.
   */
  async readWorkflowAgentActivity(sessionId: string, runId: string, agentId: string): Promise<WorkflowAgentActivity> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const sessions = providerRegistry.resolveProvider(session.provider as LLMProvider).sessions;
    const activity = await sessions.readWorkflowAgentActivity?.(sessionId, runId, agentId);
    if (!activity) {
      throw new AppError(`Workflow agent "${agentId}" was not found.`, {
        code: 'WORKFLOW_AGENT_NOT_FOUND',
        statusCode: 404,
      });
    }

    return activity;
  },

  /** Used by provider routes to report a retained terminal's actual turn state separately from transport ownership. */
  async getTerminalActivity(sessionId: string) {
    const session = sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
    if (!session || session.isArchived || !session.project_path) {
      throw new AppError('Session was not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
    }
    terminalResources.visit(session.session_id);
    const terminalActive = isAgentTerminalActive(session.project_path, session.provider, session.session_id);
    const [activity, terminalSnapshot] = await Promise.all([
      readSessionTerminalActivity(session, session.project_path, terminalActive),
      terminalActive && session.provider === 'codex' ? readAgentTerminalSnapshot(session.project_path, session.session_id) : undefined,
    ]);
    const saved = appConfigDb.get(`terminal-model:${session.provider_session_id ?? session.session_id}`);
    let modelSelection = activity.modelSelection;
    if (saved) {
      const selection = JSON.parse(saved) as typeof modelSelection;
      if (selection && selection.observedAt > (modelSelection?.observedAt ?? 0)) modelSelection = selection;
    }
    modelSelection = terminalSnapshot?.modelSelection ?? modelSelection;
    const queue = session.provider === 'codex' && session.provider_session_id
      ? codexQueuePreview(session.provider_session_id) : undefined;
    return { ...activity, ...(queue ? { queue } : {}), ...(modelSelection ? { modelSelection } : {}),
      ...(terminalSnapshot?.outputPreview && ['running', 'completed', 'failed', 'interrupted'].includes(activity.state)
        ? { outputPreview: terminalSnapshot.outputPreview } : {}), serverTime: Date.now() };
  },

  /** Cancels an observed active turn in the retained CLI for this conversation. */
  async interruptTerminalTurn(sessionId: string) {
    const session = sessionsDb.getSessionById(sessionId);
    const project = session?.project_path;
    if (!session || !project || session.isArchived
      || !isWorkspaceSessionVisible(session.provider, project, session.agent_id)
      || !['codex', 'claude'].includes(session.provider)) {
      throw new AppError('Session was not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
    }
    const { state } = await readSessionTerminalActivity(session, project,
      isAgentTerminalActive(project, session.provider, sessionId));
    if (state === 'running' || state === 'action_required' || state === 'awaiting') {
      await interruptAgentTerminal(project, session.provider, sessionId);
    }
  },

  /** Called by provider routes to report the native Codex catalog for the current session's workspace. */
  async listTerminalModels(sessionId: string) {
    const { projectPath } = resolveCodexTerminalSession(sessionId);
    return { models: await codexAppServer.listTerminalModels(projectPath) };
  },

  /** Switches the server account and reconnects only the selected conversation. */
  async switchTerminalAccount(sessionId: string, slot: string, options?: { force?: boolean }) {
    const { session, projectPath } = resolveCodexTerminalSession(sessionId);
    if (!session.provider_session_id || !session.jsonl_path
      || !isWorkspaceSessionVisible(session.provider, projectPath, session.agent_id)) {
      throw new AppError('This conversation has no native Codex history to resume.', {
        code: 'CODEX_ACCOUNT_NATIVE_REQUIRED', statusCode: 409,
      });
    }
    if (!await fsp.stat(session.jsonl_path).then(stat => stat.isFile(), () => false)) {
      throw new AppError('This conversation has no readable native Codex history to resume.', {
        code: 'CODEX_ACCOUNT_NATIVE_REQUIRED', statusCode: 409,
      });
    }
    const force = Boolean(options?.force);
    if (!force) {
      const active = isAgentTerminalActive(projectPath, 'codex', session.session_id);
      const { state } = await readSessionTerminalActivity(session, projectPath, active);
      if (chatRunRegistry.listRunningRuns().some((run) => run.sessionId === session.session_id)
        || ['awaiting', 'running', 'action_required'].includes(state)) {
        throw new AppError('Wait for this turn to finish before switching accounts.', {
          code: 'CODEX_ACCOUNT_TERMINAL_BUSY', statusCode: 409,
        });
      }
    }
    return reconnectCodexTerminal(
      { projectPath, sessionId: session.session_id, nativeId: session.provider_session_id, force },
      (reconnect, validate, stop) => codexAccountsService.switchAccount(slot, { reconnect, validate, stop }),
    );
  },

  /** Called by provider routes to apply a model and effort to the active Codex process. */
  async setTerminalModel(sessionId: string, model: string, effort?: string) {
    const { session, projectPath } = resolveCodexTerminalSession(sessionId);
    const catalog = await codexAppServer.listTerminalModels(projectPath);
    const selected = catalog.find((option) => option.value === model);
    if (!selected) {
      throw new AppError('This model is not available in the Codex catalog.', {
        code: 'TERMINAL_MODEL_UNAVAILABLE', statusCode: 409,
      });
    }
    if (effort && !selected.effort?.values.some((option) => option.value === effort)) {
      throw new AppError('That reasoning effort is unavailable for this model.', {
        code: 'TERMINAL_EFFORT_UNAVAILABLE', statusCode: 409,
      });
    }
    const active = isAgentTerminalActive(projectPath, 'codex', session.session_id);
    const { state } = await readSessionTerminalActivity(session, projectPath, active);
    if (!active || ['awaiting', 'running', 'action_required'].includes(state)) {
      throw new AppError('Wait for the current Codex turn before switching models.', {
        code: 'TERMINAL_MODEL_NOT_READY', statusCode: 409,
      });
    }
    await switchAgentTerminalModel({ projectPath, sessionId: session.session_id, model, effort });
    const selection = { model, ...(effort ? { effort } : {}), observedAt: Date.now() };
    appConfigDb.set(`terminal-model:${session.provider_session_id ?? session.session_id}`, JSON.stringify(selection));
    return selection;
  },

  /** Provider routes may change only a pending ID belonging to this session's native thread. */
  async changeTerminalQueue(sessionId: string, itemId: string, action: 'first' | 'cancel') {
    const { session, projectPath } = resolveCodexTerminalSession(sessionId);
    if (session.provider_session_id && await codexAppServer.changeQueuedMessage(projectPath, session.provider_session_id, itemId, action)) return;
    throw new AppError('The queue changed. Refresh before trying again.', { code: 'TERMINAL_QUEUE_CHANGED', statusCode: 409 });
  },

  /** Provider routes use the existing writer to steer a pending ID into the observed turn only. */
  async steerTerminalQueue(sessionId: string, itemId: string, startedAt: number | null) {
    const { session, projectPath } = resolveCodexTerminalSession(sessionId);
    const threadId = session.provider_session_id;
    if (!threadId) throw new AppError('No native queue.', { code: 'TERMINAL_QUEUE_CHANGED', statusCode: 409 });
    const verifyTurn = async () => {
      terminalResources.guard(session.session_id);
      const active = isAgentTerminalActive(projectPath, 'codex', session.session_id);
      const turn = await readSessionTerminalActivity(session, projectPath, active);
      if (turn.state !== 'running' || turn.startedAt !== startedAt || chatRunRegistry.getRun(session.session_id)?.status === 'running') {
        throw new AppError('The active turn changed.', { code: 'TERMINAL_TURN_CHANGED', statusCode: 409 });
      }
    };
    await verifyTurn();
    await codexAppServer.steerQueuedMessage(projectPath, threadId, itemId, async (message, claim) => {
      // The original send already has a queued receipt. This operation is gated by the
      // native queue claim, never by replaying the original send or the browser preview.
      await sendAgentTerminalMessage({
        sessionId: session.session_id, projectPath, provider: 'codex', requestId: randomUUID(), message,
        waitForCodexPrompt: true, followUp: 'steer',
        queuedSteer: { claim: async () => { await verifyTurn(); await claim(); }, verifyTurn },
      });
    });
    terminalResources.visit(session.session_id);
    const submittedAt = getAgentTerminalSubmission(projectPath, 'codex', session.session_id);
    if (submittedAt) appConfigDb.set(`terminal-submission:${session.session_id}`, String(submittedAt));
  },

  /** Used by provider routes to send chat text to a canonical retained terminal without spawning another writer. */
  async sendTerminalMessage(sessionId: string, message: string, requestId: string, attachments?: unknown, intelligentUi = false,
    visualLocale?: unknown, followUp?: 'queue' | 'steer') {
    const session = sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
    if (!session || session.isArchived || !session.project_path) {
      throw new AppError('Session was not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
    }
    terminalResources.guard(session.session_id);
    const originalPrompt = await buildTerminalAttachmentPrompt(message, attachments);
    // Preserve the attachment suffix and the original input budget for long messages.
    const hintedPrompt = withIntelligentUiHint(message, intelligentUi, visualLocale) + originalPrompt.slice(message.length);
    const fitsTerminal = Buffer.byteLength(hintedPrompt.replace(/\r\n/g, '\n').trim(), 'utf8') <= MAX_TERMINAL_MESSAGE_BYTES;
    if (!fitsTerminal && intelligentUi && getExplicitIntelligentUiRequest(message) !== undefined) {
      throw new AppError('The /ui request is too long for the terminal. Shorten the request and try again.', {
        code: 'TERMINAL_MESSAGE_TOO_LONG', statusCode: 400,
      });
    }
    const prompt = fitsTerminal ? hintedPrompt : originalPrompt;
    const isCodex = session.provider === 'codex';
    const run = chatRunRegistry.getRun(session.session_id);
    if (isCodex && run?.status === 'running') {
      throw new AppError('The original Codex conversation is executing in another process.', {
        code: 'CODEX_THREAD_OCCUPIED', statusCode: 409,
      });
    }
    const projectPath = session.project_path;
    const nativeId = session.provider_session_id;
    const receipt = await deliverTerminalMessageOnce({
      projectPath, provider: session.provider, sessionId: session.session_id, followUp,
      message: prompt, requestId, waitForCodexPrompt: isCodex,
      ...(isCodex && session.provider_session_id ? { codexThreadToResume: session.provider_session_id } : {}),
    }, async input => {
      // Check after receipt lookup so a lost response is still recoverable after
      // a turn change. Never turn an ordinary send into implicit steering.
      terminalResources.guard(session.session_id);
      if (isCodex && terminalResources.sleeping(session) && !followUp) {
        try { await terminalResources.change(session.session_id, 'wake'); }
        catch { throw new AppError('Open the original Codex session to resume.', {
          code: 'TERMINAL_PROTECTED', statusCode: 409, details: { delivery: 'not-started' },
        }); }
      }
      terminalResources.visit(session.session_id);
      const live = isCodex && nativeId && isAgentTerminalActive(projectPath, 'codex', session.session_id);
      const state = live ? (await readSessionTerminalActivity(session, projectPath, true)).state : undefined;
      if (followUp ? state !== 'running' || /^[!/]/.test(input.message)
        : state === 'running' || state === 'action_required' || state === 'awaiting') {
        throw new AppError('Check the current turn before sending a message.', {
          code: 'TERMINAL_TURN_CHANGED', statusCode: 409, details: { delivery: 'not-started' },
        });
      }
      if (followUp === 'queue' && nativeId) {
        return codexAppServer.addQueuedMessage(projectPath, nativeId, input.message, input.requestId);
      }
      return sendAgentTerminalMessage(input);
    });
    // Queuing must not make the running turn look like a new submission.
    if (receipt.queued) return receipt;
    const previous = Number(appConfigDb.get(`terminal-submission:${session.session_id}`)) || 0;
    appConfigDb.set(`terminal-submission:${session.session_id}`, String(Math.max(previous, receipt.submittedAt)));
    return receipt;
  },

  /**
   * Resolves one session (by app id, falling back to the provider-native id)
   * to its metadata plus the owning project.
   *
   * This backs deep links like `/session/:sessionId`: the frontend's paginated
   * project payloads only carry each project's first session page, so a
   * session opened directly by URL may not be present client-side at all —
   * this lookup is the authoritative way to learn which project owns it.
   */
  getSessionDetailsById(sessionId: string): SessionDetails {
    const session =
      sessionsDb.getSessionById(sessionId) ?? sessionsDb.getSessionByProviderSessionId(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    const projectPath = session.project_path?.trim() ? session.project_path : null;
    const project = projectPath ? projectsDb.getProjectPath(projectPath) : null;

    return {
      sessionId: session.session_id,
      provider: session.provider as LLMProvider,
      ...(session.agent_id ? { agentId: session.agent_id } : {}),
      summary: session.custom_name?.trim() || '',
      createdAt: session.created_at ?? null,
      updatedAt: session.updated_at ?? null,
      lastActivity: session.updated_at ?? session.created_at ?? null,
      isArchived: Boolean(session.isArchived),
      canRestoreInWorkspace: Boolean(project && !project.isArchived && !session.isArchived
        && isWorkspaceSessionVisible(session.provider, projectPath, session.agent_id)),
      ...(terminalResources.sleeping(session) ? { terminalSleeping: true } : {}),
      terminalActive: Boolean(projectPath && isAgentTerminalActive(projectPath, session.provider, session.session_id)),
      nativeSessionReady: Boolean(session.provider_session_id),
      project: project && projectPath
        ? {
            projectId: project.project_id,
            path: projectPath,
            fullPath: projectPath,
            displayName: resolveProjectDisplayName(projectPath, project.custom_project_name),
            isStarred: Boolean(project.isStarred),
            isArchived: Boolean(project.isArchived),
          }
        : null,
    };
  },

  /**
   * Returns archived sessions with enough project metadata for the sidebar to
   * group, filter, open, and restore them without a per-row follow-up query.
   */
  listArchivedSessions(): ArchivedSessionListItem[] {
    const archivedSessions = sessionsDb.getArchivedSessions();
    const projectCache = new Map<string, ReturnType<typeof projectsDb.getProjectPath>>();

    return archivedSessions.map((session) => {
      const projectPath = session.project_path?.trim() ? session.project_path : null;
      let project = null;

      if (projectPath) {
        if (!projectCache.has(projectPath)) {
          projectCache.set(projectPath, projectsDb.getProjectPath(projectPath));
        }
        project = projectCache.get(projectPath) ?? null;
      }

      return {
        sessionId: session.session_id,
        provider: session.provider as LLMProvider,
        ...(session.agent_id ? { agentId: session.agent_id } : {}),
        projectId: project?.project_id ?? null,
        projectPath,
        projectDisplayName: resolveProjectDisplayName(projectPath, project?.custom_project_name),
        sessionTitle: session.custom_name?.trim() || session.session_id,
        createdAt: session.created_at ?? null,
        updatedAt: session.updated_at ?? null,
        lastActivity: session.updated_at ?? session.created_at ?? null,
        isProjectArchived: Boolean(project?.isArchived),
      };
    });
  },

  /**
   * Archives or permanently deletes one persisted session row by id.
   *
   * Soft-delete mirrors the project behavior by toggling `isArchived` so the
   * row disappears from active lists but remains restorable. Force-delete
   * optionally removes the transcript file before deleting the database row.
   */
  async deleteOrArchiveSessionById(
    sessionId: string,
    options: {
      force?: boolean;
      deletedFromDisk?: boolean;
    } = {},
  ): Promise<{ sessionId: string; action: 'archived' | 'deleted'; deletedFromDisk: boolean }> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    if (!options.force) {
      sessionsDb.updateSessionIsArchived(sessionId, true);
      return {
        sessionId,
        action: 'archived',
        deletedFromDisk: false,
      };
    }

    let removedFromDisk = false;
    if (options.deletedFromDisk) {
      // Every file the conversation has lived in, not just the one the row
      // points at now: editing a message on a provider that rewinds by
      // branching moves the session onto a copy and leaves the earlier
      // transcript behind. Deleting only the current one would leave the
      // replaced turns on disk, and unreachable through the app.
      const transcripts = [
        ...(session.jsonl_path ? [session.jsonl_path] : []),
        ...sessionsDb.getSupersededTranscriptPaths(sessionId),
      ];
      for (const transcript of transcripts) {
        removedFromDisk = (await removeFileIfExists(transcript)) || removedFromDisk;
      }
    }

    sessionsDb.clearSupersededProviderSessions(sessionId);
    const deleted = sessionsDb.deleteSessionById(sessionId);
    if (!deleted) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    return {
      sessionId,
      action: 'deleted',
      deletedFromDisk: removedFromDisk,
    };
  },

  /**
   * Restores one archived session back into the active sidebar lists.
   */
  restoreSessionById(sessionId: string): { sessionId: string; isArchived: false } {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    sessionsDb.updateSessionIsArchived(sessionId, false);
    return { sessionId, isArchived: false };
  },

  /**
   * Renames one session by id without requiring the caller to pass provider.
   */
  async renameSessionById(sessionId: string, summary: string): Promise<{ sessionId: string; summary: string }> {
    const session = sessionsDb.getSessionById(sessionId);
    if (!session) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }

    // Commit the native name first. If Codex refuses it, do not leave a local
    // title that disagrees with the actual thread.
    if (session.provider === 'codex' && session.provider_session_id) {
      await codexAppServer.setThreadName(session.provider_session_id, summary);
    }
    sessionsDb.updateSessionCustomName(sessionId, summary, true);
    await broadcastSessionUpserted(sessionId, { metadataOnly: true });
    return { sessionId, summary };
  },
};
