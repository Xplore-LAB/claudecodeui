import {
  expireAuthSession,
  getStoredAuthToken,
  storeAuthToken,
} from '@/shared/authToken';
import { XPLORE_REPOSITORY } from '@/shared/constants';
import { createUuid, IS_PLATFORM } from '@/shared/utils';
import { readVoiceConfig, voiceConfigHeaders } from '@/shared/voiceConfig';
import type {
  AgentModelChannelDraft, AgentModelChannelRequest, AndroidNotificationState, ChatAttachment, ConfigurableModelAgent,
  PaperEvidenceNote, PaperEvidenceSource, ProjectPlan, TerminalFollowUp, TerminalQueueAction,
} from '@/shared/types';

/** Used at bootstrap to keep all browser transports inside the reverse-proxy mount. */
export function installDeploymentTransport(basePath: string) {
  const prefix = basePath.replace(/\/+$/, '');
  if (!prefix || prefix === '/') return;

  function mountedUrl(input: string | URL): string {
    const url = new URL(String(input), window.location.href);
    const localHttp = url.origin === window.location.origin;
    const localSocket = url.host === window.location.host
      && url.protocol === (window.location.protocol === 'https:' ? 'wss:' : 'ws:');
    if ((localHttp || localSocket) && url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) {
      url.pathname = prefix + url.pathname;
    }
    return url.href;
  }

  // Plugins and upload/search views use native transports as well as the API helpers.
  const originalFetch = window.fetch.bind(window);
  window.fetch = (input, options) => {
    const request = input instanceof Request
      ? new Request(mountedUrl(input.url), input)
      : mountedUrl(input);
    return originalFetch(request, options);
  };
  for (const name of ['WebSocket', 'EventSource'] as const) {
    const constructor = window[name];
    if (!constructor) continue;
    Object.defineProperty(window, name, {
      configurable: true,
      writable: true,
      value: new Proxy(constructor, {
        construct(target, args) {
          return Reflect.construct(target, [mountedUrl(args[0]), ...args.slice(1)]);
        },
      }),
    });
  }
  XMLHttpRequest.prototype.open = new Proxy(XMLHttpRequest.prototype.open, {
    apply(target, receiver, args) {
      return Reflect.apply(target, receiver, [args[0], mountedUrl(args[1]), ...args.slice(2)]);
    },
  });
}

/** Opens the server's noVNC viewer using a short-lived ticket from the signed-in workspace. */
export async function getRemoteBrowserUrl(): Promise<string> {
  const bundle = import.meta.env.VITE_DESKTOP_VIEWER;
  const viewer = import.meta.env.BASE_URL + (bundle || 'remote-browser/vnc.html');
  const response = await authenticatedFetch('/remote-browser/ticket', { method: 'POST' });
  if (!response.ok) throw new Error(String(response.status));
  const { ticket } = await response.json() as { ticket: string };
  const options = new URLSearchParams({
    autoconnect: '1',
    resize: 'scale',
    path: 'socket?ticket=' + encodeURIComponent(ticket),
  });
  return viewer + '#' + options;
}

// Headers are a plain record rather than the full `HeadersInit` union so the
// defaults below can be merged with a caller's headers by spreading.
export type ApiRequestOptions = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
};

// Utility function for authenticated API calls
export const authenticatedFetch = (
  url: string,
  options: ApiRequestOptions = {},
): Promise<Response> => {
  const token = getStoredAuthToken();

  const defaultHeaders: Record<string, string> = {};

  // Only set Content-Type for non-FormData requests
  if (!(options.body instanceof FormData)) {
    defaultHeaders['Content-Type'] = 'application/json';
  }

  if (!IS_PLATFORM && token) {
    defaultHeaders['Authorization'] = `Bearer ${token}`;
  }

  return fetch(url, {
    ...options,
    // Every response here can carry X-Refreshed-Token or X-Auth-Error, and a
    // served-from-cache response replays the headers it was stored with. Those
    // headers describe one moment in one session, so they must never be reused:
    // a stale X-Refreshed-Token overwrote the current token with an expired one
    // on every start, which then got discarded as expired.
    cache: 'no-store',
    headers: {
      ...defaultHeaders,
      ...options.headers,
    },
  }).then((response) => {
    // Anonymous startup requests and replies from a previous login must not
    // expire or overwrite the session that is currently shown in the UI.
    const isCurrentSession = !IS_PLATFORM && Boolean(token)
      && localStorage.getItem('auth-token') === token;
    const refreshedToken = response.headers.get('X-Refreshed-Token');
    if (response.ok && isCurrentSession && refreshedToken) {
      storeAuthToken(refreshedToken);
    }
    // Belt and braces for any path that still reaches a cached response: only a
    // real rejection ends the session. Note that a revalidated response surfaces
    // its stored status (typically 200), not the 304 from the wire, so the
    // header alone says nothing about the current request.
    if (isCurrentSession && response.status === 401 && response.headers.get('X-Auth-Error')) {
      expireAuthSession();
    }
    return response;
  });
};

// ─── Request helpers ────────────────────────────────────────────────────────
// Every endpoint below goes through these so verb, JSON encoding and query
// serialization stay consistent across the whole frontend.

type QueryValue = string | number | boolean | null | undefined;

// Serializes a query object into `?a=1&b=2` (or an empty string). Empty and
// `false` values are dropped so optional flags can be passed unconditionally.
const query = (params: Record<string, QueryValue>): string => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '' || value === false) {
      continue;
    }
    search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
};

/**
 * Reads a `{ success, error, details }` envelope response, throwing the server's
 * message when the request failed.
 *
 * Endpoints return a bare Response, so call sites unwrap it themselves. Most do
 * so in ways that differ deliberately (bare casts where the caller inspects the
 * payload, abort-aware reads in the git panel); this is the shared form for
 * callers that want a failed request to throw.
 */
export class ApiRequestError extends Error {
  readonly code?: string;
  readonly details?: unknown;
  readonly status: number;

  constructor(message: string, options: { code?: string; details?: unknown; status: number }) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = options.code;
    this.details = options.details;
    this.status = options.status;
  }
}

/**
 * Reads a `{ success, error, details }` envelope response, throwing an
 * ApiRequestError carrying the server's machine-readable error code when one
 * is present. Accepts both legacy string envelopes (`error: 'message'`) and
 * the structured AppError envelope (`error: { code, message, details }`).
 */
export async function readApiJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok || data.success === false) {
    const raw = data.error ?? data.details;
    const payload = raw && typeof raw === 'object' ? raw : {};
    const message = (typeof raw === 'string' ? raw : payload?.message) || data.details || `Request failed (${response.status})`;
    throw new ApiRequestError(message, {
      code: typeof payload?.code === 'string' ? payload.code : undefined,
      details: payload?.details ?? data.details,
      status: response.status,
    });
  }
  return data as T;
}

/**
 * Picks the server's human-readable message out of a failed response body, or
 * null when it carries none. Accepts the legacy string envelope
 * (`error: 'message'`), the structured AppError envelope
 * (`error: { code, message, details }`) and a top-level `message`.
 *
 * The non-throwing counterpart of readApiJson, used by the auth and onboarding
 * screens because they show their own localized message when the server gives
 * none, and by the plugins context for failed plugin list, install, update,
 * uninstall and toggle calls, which all answer with the structured envelope.
 */
export function readApiErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== 'object') {
    return null;
  }

  const { error, message } = body as { error?: unknown; message?: unknown };
  const candidates = [
    error && typeof error === 'object' ? (error as { message?: unknown }).message : error,
    message,
  ];
  // The body is unchecked JSON: anything but a non-blank string is skipped, as
  // an object rendered as a React child throws and unmounts the screen.
  const readable = candidates.find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== '',
  );
  return readable ?? null;
}

const get = (url: string, options: ApiRequestOptions = {}) => authenticatedFetch(url, options);

const withBody =
  (method: string) =>
    (url: string, body?: unknown, options: ApiRequestOptions = {}) =>
      authenticatedFetch(url, {
        method,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...options,
      });

const post = withBody('POST');
const put = withBody('PUT');
const patch = withBody('PATCH');
const del = withBody('DELETE');

// ─── URL builders ───────────────────────────────────────────────────────────
// Exported for the consumers that cannot go through `authenticatedFetch`:
// `EventSource` and `XMLHttpRequest` need a bare URL.

/**
 * Persisted messages for one session. Omitting `limit` requests the whole
 * transcript; passing one always pairs it with an explicit offset so automatic
 * refreshes can never accidentally become an unbounded transcript request.
 */
export const sessionMessagesUrl = (
  sessionId: string,
  { limit = null, offset = 0, viewOnly = false }: { limit?: number | null; offset?: number; viewOnly?: boolean } = {},
): string => {
  const base = `/api/providers/sessions/${encodeURIComponent(sessionId)}/messages`;
  return base + query({ ...(limit == null ? {} : { limit, offset: offset ?? 0 }), ...(viewOnly ? { viewOnly: 1 } : {}) });
};

const fileContentPath = (projectId: string, filePath: string) =>
  `/api/file-tree/projects/${projectId}/files/content${query({ path: filePath })}`;

/** Used by PDF.js to issue authenticated byte-range requests for a workspace citation. */
export function workspacePdfSource(projectId: string, filePath: string): { url: string; httpHeaders: Record<string, string> } {
  const base = import.meta.env.BASE_URL.replace(/\/+$/, '');
  const token = getStoredAuthToken();
  return {
    url: base + fileContentPath(projectId, filePath),
    httpHeaders: !IS_PLATFORM && token ? { Authorization: `Bearer ${token}` } : {},
  };
}

const pluginAssetPath = (pluginName: string, assetFile: string) =>
  `/api/plugins/${encodeURIComponent(pluginName)}/assets/${encodeURIComponent(assetFile)}`;

const lingerTenantPath = (id: string) => `/api/linger/data/tenants/${encodeURIComponent(id)}`;
const lingerRoomPath = (id: string) => `/api/linger/data/rooms/${encodeURIComponent(id)}`;

// ─── API endpoints ──────────────────────────────────────────────────────────
// Every `/api/...` path the frontend talks to is declared here; components
// import a named method instead of assembling URLs of their own.

export const api = {
  openAiBalance: (signal: AbortSignal) => get('/remote-browser/openai-balance', { signal }),
  exportAnnotatedPaper: (file: Blob, notes: unknown) => {
    const body = new FormData();
    body.append('pdf', file, 'paper.pdf');
    body.append('notes', JSON.stringify(notes));
    return authenticatedFetch('/api/paper-library/annotate', { method: 'POST', body });
  },
  reflowPaper: (file: Blob) =>
    authenticatedFetch('/api/paper-library/reflow', {
      method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file,
    }),
  downloadPaper: (reference: string, options: ApiRequestOptions = {}) =>
    post('/api/paper-library/download', { reference }, options),
  translatePaperExcerpt: (source: string, target: 'zh-CN' | 'zh-TW', options: ApiRequestOptions = {}) =>
    post('/api/paper-library/translate-excerpt', { source, target }, options),
  zoteroCloudStatus: (options: ApiRequestOptions = {}) => get('/api/paper-library/zotero', options),
  connectZoteroCloud: (apiKey: string) => put('/api/paper-library/zotero', { apiKey }),
  disconnectZoteroCloud: () => del('/api/paper-library/zotero'),
  syncZoteroPaper: (body: {
    reference: string;
    tags: string[];
    notes: Pick<PaperEvidenceNote, 'id' | 'page' | 'category' | 'quote' | 'region' | 'comment'>[];
    workspace?: PaperEvidenceSource & { edition: string };
  }) => post('/api/paper-library/zotero/sync', body),
  linger: {
    status: (options?: ApiRequestOptions) => get('/api/linger/status', options),
    connect: (options?: ApiRequestOptions) => post('/api/linger/connect', undefined, options),
    openWeb: (options?: ApiRequestOptions) => post('/api/linger/web-session', undefined, options),
    closeWeb: () => post('/api/linger/web-logout', undefined, { keepalive: true }),
    login: (identifier: string, password: string) => post('/api/linger/login', { identifier, password }),
    logout: () => post('/api/linger/logout'),
    tenants: (options?: ApiRequestOptions) => get('/api/linger/data/tenants', options),
    anotherMe: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/another-me`, options),
    rooms: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/rooms?limit=50`, options),
    createRoom: (tenant: string, name: string) => post(`${lingerTenantPath(tenant)}/rooms`, { name }),
    messages: (room: string, options?: ApiRequestOptions) => get(`${lingerRoomPath(room)}/messages?limit=60`, options),
    runStatuses: (room: string, options?: ApiRequestOptions) => get(`${lingerRoomPath(room)}/run-statuses`, options),
    send: (room: string, text: string, idempotencyKey: string) => post(`${lingerRoomPath(room)}/messages`,
      { raw_message: text, segments: [{ type: 'text', content: text }] }, { headers: { 'Idempotency-Key': idempotencyKey } }),
    wiki: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/personal-wiki`, options),
    wikiDocuments: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/personal-wiki/documents?limit=50`, options),
    documents: (view: 'owned' | 'recent' | 'shared', options?: ApiRequestOptions) =>
      get('/api/linger/data/library/documents' + query({ view, limit: 50 }), options),
    uploadDocument: (tenant: string, wiki: boolean, file: File, idempotencyKey: string) => {
      const body = new FormData();
      const dot = file.name.lastIndexOf('.');
      const extension = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : '';
      const formats: Record<string, string> = { md: 'markdown', txt: 'plain_text', log: 'plain_text', htm: 'html' };
      body.append('filename', file.name);
      body.append('representation_format', formats[extension] ?? (extension || 'binary'));
      if (file.type) body.append('media_type', file.type);
      body.append('content', file);
      const target = wiki ? 'personal-wiki/documents' : 'documents';
      return authenticatedFetch(`${lingerTenantPath(tenant)}/${target}/uploads`, {
        method: 'POST', body, headers: { 'Idempotency-Key': idempotencyKey },
      });
    },
    document: (id: string, options?: ApiRequestOptions) => get(`/api/linger/data/documents/${encodeURIComponent(id)}`, options),
    documentVersion: (id: string, options?: ApiRequestOptions) => get(`/api/linger/data/document-versions/${encodeURIComponent(id)}`, options),
    documentContent: (id: string, options?: ApiRequestOptions) => get(`/api/linger/data/document-versions/${encodeURIComponent(id)}/content`, options),
    documentLatestContent: (id: string, options?: ApiRequestOptions) => get(`/api/linger/data/documents/${encodeURIComponent(id)}/downloads`, options),
    routines: (room: string, options?: ApiRequestOptions) => get(`${lingerRoomPath(room)}/routines?limit=40`, options),
    createReminder: (room: string, name: string, instruction: string, runAt: string, timezone: string) => post(
      `${lingerRoomPath(room)}/routines`, { name, instruction, cadence: { kind: 'once', timezone, run_at: runAt } }),
    workItems: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/work-items?limit=50`, options),
    createWorkItem: (tenant: string, title: string, idempotencyKey: string) => post(`${lingerTenantPath(tenant)}/work-items`,
      { title, kind: 'issue' }, { headers: { 'Idempotency-Key': idempotencyKey } }),
    computers: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/local-computers`, options),
    agents: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/agents?limit=50`, options),
    connectors: (options?: ApiRequestOptions) => get('/api/linger/data/external-apps', options),
    voicePolicy: (tenant: string, options?: ApiRequestOptions) => get(`${lingerTenantPath(tenant)}/voice-media-policy`, options),
  },
  // Auth endpoints (no token required)
  auth: {
    status: () => fetch('/api/auth/status', { cache: 'no-store' }),
    loginWithAccessKey: (accessKey: string) => fetch('/api/auth/key-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ accessKey }),
    }),
    login: (username: string, password: string) => fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    register: (username: string, password: string) => fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
    refresh: () => post('/api/auth/refresh'),
    user: () => get('/api/auth/user'),
  },

  // Protected endpoints
  // config endpoint removed - no longer needed (frontend uses window.location)
  // After the projectName → projectId migration the path/query identifier is
  // the DB-assigned `projectId`; parameter names reflect that for clarity.
  projects: () => get('/api/projects'),
  projectPlan: (projectId: string) => get(`/api/projects/${encodeURIComponent(projectId)}/plan`),
  saveProjectPlan: (projectId: string, plan: ProjectPlan) => put(`/api/projects/${encodeURIComponent(projectId)}/plan`, plan),
  archivedProjects: () => get('/api/projects/archived'),
  projectSessions: (
    projectId: string,
    { limit = 20, offset = 0 }: { limit?: number; offset?: number } = {},
    options: ApiRequestOptions = {},
  ) =>
    get(
      `/api/projects/${encodeURIComponent(projectId)}/sessions${query({ limit, offset })}`,
      options,
    ),
  projectTaskmaster: (projectId: string) =>
    get(`/api/projects/${encodeURIComponent(projectId)}/taskmaster`),
  renameProject: (projectId: string, displayName: string) =>
    put(`/api/projects/${projectId}/rename`, { displayName }),
  restoreProject: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/restore`),
  // `hardDelete` => server `?force=true` (remove DB row + Claude *.jsonl + sessions rows for path).
  deleteProject: (projectId: string, hardDelete = false) =>
    del(`/api/projects/${projectId}${query({ force: hardDelete })}`),
  createProject: (projectData: unknown) => post('/api/projects/create-project', projectData),
  migrateLegacyProjectStars: (projectIds: string[]) =>
    post('/api/projects/migrate-legacy-stars', { projectIds }),
  toggleProjectStar: (projectId: string) =>
    post(`/api/projects/${encodeURIComponent(projectId)}/toggle-star`),
  // A clone is two requests: the details (GitHub token included) go in this
  // POST body, and the returned `cloneId` is all the progress stream's URL
  // carries — URLs land in access logs, proxy logs and browser history.
  startProjectClone: (cloneRequest: {
    path: string;
    githubUrl: string;
    githubTokenId: number | null;
    newGithubToken: string | null;
  }) => post('/api/projects/clone', cloneRequest),
  // EventSource cannot send an Authorization header, so the token rides along as
  // a query parameter on the streaming endpoints below.
  cloneProjectProgressUrl: ({ cloneId }: { cloneId: string }) =>
    `/api/projects/clone-progress${query({ cloneId, token: getStoredAuthToken() })}`,
  searchConversationsUrl: (searchQuery: string, limit = 50) =>
    `/api/providers/search/sessions${query({
      q: searchQuery,
      limit,
      token: getStoredAuthToken(),
    })}`,

  // Session endpoints. Provider/project metadata are resolved by the backend
  // from the session id.
  // Session deletion mirrors project deletion:
  // - default: archive only (`isArchived = 1`)
  // - hardDelete: remove the row and, by default, its persisted transcript file
  deleteSession: (sessionId: string, hardDelete = false) =>
    del(`/api/providers/sessions/${sessionId}${query({ force: hardDelete })}`),
  getArchivedSessions: () => get('/api/providers/sessions/archived'),
  // Resolves one session (by app id or provider-native id) to its metadata and
  // owning project — used when a /session/<id> URL isn't in loaded payloads.
  sessionDetails: (sessionId: string, options: ApiRequestOptions = {}) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}`, options),
  terminalMessage: (sessionId: string, message: string, requestId: string, { attachments, intelligentUi, visualLocale, followUp, ...options }: ApiRequestOptions & { attachments?: ChatAttachment[]; intelligentUi?: boolean; visualLocale?: string; followUp?: TerminalFollowUp } = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-messages`, {
      message, requestId, ...(followUp ? { followUp } : {}), ...(attachments?.length ? { attachments } : {}), ...(intelligentUi ? { intelligentUi, visualLocale } : {}),
    }, options),
  changeTerminalQueue: (sessionId: string, id: string, action: TerminalQueueAction,
    { startedAt, ...options }: ApiRequestOptions & { startedAt?: number | null } = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-queue/${encodeURIComponent(id)}`,
      action === 'steer' ? { action, startedAt } : { action }, options),
  interruptTerminalTurn: (sessionId: string) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-interrupt`, {}),
  terminalResources: (options: ApiRequestOptions = {}) => get('/api/providers/terminal-resources', options),
  terminalPower: (sessionId: string, action: 'sleep' | 'wake' | 'keep' | 'auto') =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-power`, { action }),
  setTerminalAutomatic: (enabled: boolean) => post('/api/providers/terminal-resources/automatic', { enabled }),
  terminalActivity: (sessionId: string, options: ApiRequestOptions = {}) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-activity`, options),
  listTerminalModels: (sessionId: string, options: ApiRequestOptions = {}) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-model`, options),
  switchTerminalAccount: (sessionId: string, slot: string, options?: { force?: boolean }) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-account`, options?.force ? { slot, force: true } : { slot }),
  setTerminalModel: (sessionId: string, model: string, effort: string | undefined, options: ApiRequestOptions = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/terminal-model`, { model, effort }, options),
  runningSessions: () => get('/api/providers/sessions/running'),
  recentConversations: (
    { limit = 40, offset = 0 }: { limit?: number; offset?: number } = {},
    options: ApiRequestOptions = {},
  ) => get(`/api/providers/sessions/recent${query({ limit, offset })}`, options),
  providerSessionId: (sessionId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/provider-id`),
  restoreSession: (sessionId: string) => post(`/api/providers/sessions/${sessionId}/restore`),
  // Creates an independent session holding this one's conversation up to
  // `upToAnchorId` (all of it when omitted). The source is left untouched.
  forkSession: (sessionId: string, body: { upToAnchorId?: string; title?: string } = {}) =>
    post(`/api/providers/sessions/${encodeURIComponent(sessionId)}/fork`, body),
  renameSession: (sessionId: string, summary: string) =>
    put(`/api/providers/sessions/${sessionId}`, { summary }),
  // What one agent of a workflow run did, read from its transcript on demand
  // when its row in the workflow card is opened.
  workflowAgentActivity: (sessionId: string, runId: string, agentId: string) =>
    get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/workflows/${encodeURIComponent(runId)}/agents/${encodeURIComponent(agentId)}`),

  // Scheduled messages: send a message to a session at a future time.
  scheduledMessages: {
    list: (sessionId?: string) =>
      get(`/api/scheduled-messages${sessionId ? query({ sessionId }) : ''}`),
    create: (body: { sessionId: string; content: string; scheduledFor: string; options?: unknown }) =>
      post('/api/scheduled-messages', body),
    cancel: (id: string) => del(`/api/scheduled-messages/${encodeURIComponent(id)}`),
  },

  // Workspace file tree
  readFile: (projectId: string, filePath: string) =>
    get(`/api/file-tree/projects/${projectId}/file${query({ filePath })}`),
  // Raw bytes for a workspace file. The endpoint requires the auth header, so
  // media call sites fetch a blob through here instead of using a bare `src`.
  readWorkspacePdfPage: (projectId: string, filePath: string, page: number,
    anchor: { quote?: string; rect?: string } = {}, options: ApiRequestOptions = {}) =>
    get(`/api/file-tree/projects/${encodeURIComponent(projectId)}/files/pdf-page${query({ path: filePath, page, ...anchor })}`, options),
  readPresentationPreview: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
    get(`/api/file-tree/projects/${encodeURIComponent(projectId)}/files/presentation-preview${query({ path: filePath })}`, options),
  readFileBlob: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
    get(fileContentPath(projectId, filePath), options),
  saveFile: (projectId: string, filePath: string, content: string) =>
    put(`/api/file-tree/projects/${projectId}/file`, { filePath, content }),
  getFiles: (projectId: string, options: ApiRequestOptions = {}, revealDirectory?: string, expandedDirectories?: string) =>
    get(`/api/file-tree/projects/${projectId}/files${query({ respectGitignore: true, revealDirectory, expandedDirectories })}`, options),

  // File operations
  createFile: (
    projectId: string,
    { path, type, name }: { path: string; type: string; name: string },
  ) => post(`/api/file-tree/projects/${projectId}/files/create`, { path, type, name }),

  renameFile: (projectId: string, { oldPath, newName }: { oldPath: string; newName: string }) =>
    put(`/api/file-tree/projects/${projectId}/files/rename`, { oldPath, newName }),

  deleteFile: (projectId: string, { path, type }: { path: string; type: string }) =>
    del(`/api/file-tree/projects/${projectId}/files`, { path, type }),

  // Uploads with a progress bar go through XMLHttpRequest, which needs the URL.
  uploadFilesUrl: (projectId: string) =>
    `/api/file-tree/projects/${encodeURIComponent(projectId)}/files/upload`,

  // Browse filesystem for project suggestions
  browseFilesystem: (dirPath: string | null = null) =>
    get(`/api/file-tree/browse-filesystem${query({ path: dirPath })}`),

  createFolder: (folderPath: string) => post('/api/file-tree/create-folder', { path: folderPath }),

  // Git endpoints. The `project` param carries the DB projectId post-migration.
  git: {
    status: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/status${query({ project: projectId })}`, options),
    diff: (projectId: string, filePath: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/diff${query({ project: projectId, file: filePath })}`, options),
    commitDiff: (projectId: string, commit: string) =>
      get(`/api/git/commit-diff${query({ project: projectId, commit })}`),
    fileWithDiff: (projectId: string, filePath: string) =>
      get(`/api/git/file-with-diff${query({ project: projectId, file: filePath })}`),
    branches: (projectId: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/branches${query({ project: projectId })}`, options),
    branchDiff: (projectId: string, base: string, options: ApiRequestOptions = {}) =>
      get(`/api/git/branch-diff${query({ project: projectId, base })}`, options),
    // `oldPath` is the pre-rename path of a renamed file so the server can diff the rename itself.
    branchDiffFile: (
      projectId: string,
      base: string,
      filePath: string,
      oldPath?: string,
      options: ApiRequestOptions = {},
    ) => get(`/api/git/branch-diff/file${query({ project: projectId, base, file: filePath, oldPath })}`, options),
    remoteStatus: (projectId: string) =>
      get(`/api/git/remote-status${query({ project: projectId })}`),
    commits: (
      projectId: string,
      { limit }: { limit?: number } = {},
      options: ApiRequestOptions = {},
    ) => get(`/api/git/commits${query({ project: projectId, limit })}`, options),
    checkout: (projectId: string, branch: string) =>
      post('/api/git/checkout', { project: projectId, branch }),
    createBranch: (projectId: string, branch: string) =>
      post('/api/git/create-branch', { project: projectId, branch }),
    deleteBranch: (projectId: string, branch: string, force = false) =>
      post('/api/git/delete-branch', { project: projectId, branch, force }),
    fetch: (projectId: string) => post('/api/git/fetch', { project: projectId }),
    pull: (projectId: string) => post('/api/git/pull', { project: projectId }),
    push: (projectId: string) => post('/api/git/push', { project: projectId }),
    publish: (projectId: string, branch: string) =>
      post('/api/git/publish', { project: projectId, branch }),
    discard: (projectId: string, file: string) =>
      post('/api/git/discard', { project: projectId, file }),
    deleteUntracked: (projectId: string, file: string) =>
      post('/api/git/delete-untracked', { project: projectId, file }),
    stage: (projectId: string, files: string[]) =>
      post('/api/git/stage', { project: projectId, files }),
    unstage: (projectId: string, files: string[]) =>
      post('/api/git/unstage', { project: projectId, files }),
    commit: (projectId: string, message: string, files: string[]) =>
      post('/api/git/commit', { project: projectId, message, files }),
    initialCommit: (projectId: string) => post('/api/git/initial-commit', { project: projectId }),
    init: (projectId: string) => post('/api/git/init', { project: projectId }),
    revertLocalCommit: (projectId: string) =>
      post('/api/git/revert-local-commit', { project: projectId }),
    generateCommitMessage: (projectId: string, files: string[], provider: string) =>
      post('/api/git/generate-commit-message', { project: projectId, files, provider }),
  },

  worktrees: {
    list: (projectId: string) => get(`/api/worktrees${query({ project: projectId })}`),
    create: (
      projectId: string,
      { branch, baseBranch }: { branch: string; baseBranch: string | null },
    ) => post('/api/worktrees/create', { project: projectId, branch, baseBranch }),
    open: (projectId: string, worktreePath: string) =>
      post('/api/worktrees/open', { project: projectId, worktreePath }),
    merge: (
      projectId: string,
      worktreePath: string,
      options: { squash?: boolean; message?: string; removeAfterMerge?: boolean },
    ) => post('/api/worktrees/merge', { project: projectId, worktreePath, ...options }),
    remove: (
      projectId: string,
      worktreePath: string,
      options: { force?: boolean; deleteBranch?: boolean },
    ) => post('/api/worktrees/remove', { project: projectId, worktreePath, ...options }),
  },

  // Provider (coding agent) endpoints — models, capabilities, sessions, MCP, skills.
  providers: {
    workspaceAgents: (options: ApiRequestOptions = {}) => get('/api/providers/workspace-agents', options),
    capabilities: () => get('/api/providers/capabilities'),
    authStatus: (provider: string) =>
      get(`/api/providers/${encodeURIComponent(provider)}/auth/status`),
    claudeSettingsPermissions: () => get('/api/providers/claude/settings-permissions'),
    codexQuota: (signal: AbortSignal) => get('/api/providers/codex/quota', { signal }),
    codexAccounts: (signal?: AbortSignal) => get('/api/providers/codex/accounts', signal ? { signal } : {}),
    switchCodexAccount: (slot?: string) =>
      post('/api/providers/codex/accounts/switch', slot === undefined ? {} : { slot }),
    startCodexAccountLogin: (name?: string) =>
      post('/api/providers/codex/accounts/login', name ? { name } : {}),
    codexAccountLoginStatus: (loginId: string, signal?: AbortSignal) =>
      get(`/api/providers/codex/accounts/login/${encodeURIComponent(loginId)}`, signal ? { signal } : {}),
    cancelCodexAccountLogin: (loginId: string) =>
      del(`/api/providers/codex/accounts/login/${encodeURIComponent(loginId)}`),
    deleteCodexAccount: (slot: string) =>
      del(`/api/providers/codex/accounts/${encodeURIComponent(slot)}`),
    agyQuota: (signal: AbortSignal) => get('/api/providers/agy/quota', { signal }),

    models: (provider: string, sessionId?: string) =>
      get(`/api/providers/${provider}/models${sessionId ? '?sessionId=' + encodeURIComponent(sessionId) : ''}`),
    createModel: (provider: string, input: unknown) =>
      post(`/api/providers/${provider}/models`, input),
    updateModel: (provider: string, recordId: string | number, input: unknown) =>
      patch(`/api/providers/${provider}/models/${recordId}`, input),
    deleteModel: (provider: string, recordId: string | number) =>
      del(`/api/providers/${provider}/models/${recordId}`),
    setCustomModelsOnly: (provider: string, enabled: boolean) =>
      put(`/api/providers/${provider}/models/custom-only`, { enabled }),

    createSession: (payload: {
      provider: string;
      agentId?: string;
      projectPath: string;
      initialMessage?: unknown;
    }) => post('/api/providers/sessions', payload),
    sessionMessages: (
      sessionId: string,
      pagination: Parameters<typeof sessionMessagesUrl>[1] = {},
      options: ApiRequestOptions = {},
    ) => get(sessionMessagesUrl(sessionId, pagination), options),
    sessionQuestions: (sessionId: string, options: ApiRequestOptions = {}) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/questions`, options),
    sessionQuestionContext: (sessionId: string, timestamp: string, options: ApiRequestOptions = {}) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/question-context${query({ timestamp })}`, options),
    sessionTokenUsage: (sessionId: string) =>
      get(`/api/providers/sessions/${encodeURIComponent(sessionId)}/token-usage`),
    sessionActiveModel: (provider: string, sessionId: string) =>
      get(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`),
    setSessionActiveModel: (provider: string, sessionId: string, model: string) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-model`, {
        model,
      }),
    setSessionActiveEffort: (provider: string, sessionId: string, effort: string) =>
      post(`/api/providers/${provider}/sessions/${encodeURIComponent(sessionId)}/active-effort`, {
        effort,
      }),

    mcpServers: (
      provider: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) => get(`/api/providers/${provider}/mcp/servers${query({ scope, workspacePath })}`),
    saveMcpServer: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/mcp/servers`, payload),
    deleteMcpServer: (
      provider: string,
      serverName: string,
      { scope, workspacePath }: { scope: string; workspacePath?: string },
    ) =>
      del(
        `/api/providers/${provider}/mcp/servers/${encodeURIComponent(serverName)}${query({ scope, workspacePath })}`,
      ),
    saveGlobalMcpServer: (payload: unknown) => post('/api/providers/mcp/servers/global', payload),

    skills: (provider: string, { workspacePath, signal }: { workspacePath?: string; signal?: AbortSignal } = {}) =>
      get(`/api/providers/${encodeURIComponent(provider)}/skills${query({ workspacePath })}`, { signal }),
    saveSkills: (provider: string, payload: unknown) =>
      post(`/api/providers/${provider}/skills`, payload),
  },

  // Slash commands
  commands: {
    // `projectPath` stays optional: a workspace without a resolved path omits
    // the field entirely, which is what the server expects.
    list: (projectPath: string | undefined) => post('/api/commands/list', { projectPath }),
    execute: (payload: unknown) => post('/api/commands/execute', payload),
  },

  wechatArticle: (url: string, options?: ApiRequestOptions) =>
    get('/api/wechat-articles' + query({ url }), options),

  // Chat attachments, stored globally under ~/.cloudcli/assets
  assets: {
    uploadFiles: (formData: FormData, options: ApiRequestOptions = {}) =>
      authenticatedFetch('/api/assets/files', {
        ...options,
        method: 'POST',
        headers: {}, // Let browser set Content-Type for FormData
        body: formData,
      }),
    file: (storedName: string) => get(`/api/assets/files/${encodeURIComponent(storedName)}`),
    image: (filename: string, options: ApiRequestOptions = {}) =>
      get(`/api/assets/images/${encodeURIComponent(filename)}`, options),
  },

  // TaskMaster endpoints — all addressed by DB projectId post-migration.
  taskmaster: {
    // Update a task
    updateTask: (projectId: string, taskId: string | number, updates: unknown) =>
      put(`/api/taskmaster/update-task/${projectId}/${taskId}`, updates),

    tasks: (projectId: string) => get(`/api/taskmaster/tasks/${encodeURIComponent(projectId)}`),
    mcpStatus: () => get('/api/taskmaster/mcp-status'),
    installationStatus: () => get('/api/taskmaster/installation-status'),

    prdFiles: (projectId: string) => get(`/api/taskmaster/prd/${encodeURIComponent(projectId)}`),
    prdFile: (projectId: string, fileName: string) =>
      get(`/api/taskmaster/prd/${encodeURIComponent(projectId)}/${encodeURIComponent(fileName)}`),
    savePrd: (projectId: string, { fileName, content }: { fileName: string; content: string }) =>
      post(`/api/taskmaster/prd/${encodeURIComponent(projectId)}`, { fileName, content }),
  },

  // User endpoints
  user: {
    gitConfig: () => get('/api/user/git-config'),
    updateGitConfig: (gitName: string, gitEmail: string) =>
      post('/api/user/git-config', { gitName, gitEmail }),
    onboardingStatus: () => get('/api/user/onboarding-status'),
    completeOnboarding: () => post('/api/user/complete-onboarding'),

    // Preferences and chat drafts live server-side so they follow the user
    // from one device to another. `savePreferences` is a merge-patch: only the
    // keys it is given are written.
    preferences: () => get('/api/user/preferences'),
    savePreferences: (updates: Record<string, unknown>) =>
      patch('/api/user/preferences', updates),
    drafts: () => get('/api/user/drafts'),
    refineDraft: (draft: string, options?: ApiRequestOptions) =>
      post('/api/user/drafts/refine', { draft }, options),
    saveDraft: (scope: string, draft: { text: string; queuedMessage?: unknown }) =>
      put('/api/user/drafts', { scope, ...draft }),
    deleteDraft: (scope: string) => del('/api/user/drafts', { scope }),
  },

  notifications: {
    registerAndroid: (deviceId: string) => post('/api/notifications/endpoints/current', { channel: 'android', endpointId: deviceId, label: 'Android', metadata: { platform: 'android' } }),
    disableAndroid: (deviceId: string) => del(`/api/notifications/endpoints/android/${encodeURIComponent(deviceId)}`),
    test: () => post('/api/notifications/test', {}),
  },

  // Server-side settings: API keys, stored credentials, notifications, web push
  settings: {
    agentModels: () => get('/api/settings/agent-models'),
    agentModelChannels: () => get('/api/settings/agent-models/channels'),
    saveAgentModelChannel: (input: AgentModelChannelDraft) => post('/api/settings/agent-models/channels', input),
    deleteAgentModelChannel: (id: string) => del(`/api/settings/agent-models/channels/${encodeURIComponent(id)}`),
    testAgentModels: (input: AgentModelChannelRequest) => post('/api/settings/agent-models/test', input),
    applyAgentModels: (input: AgentModelChannelRequest) => post('/api/settings/agent-models/apply', input),
    restoreAgentModel: (agent: ConfigurableModelAgent) => post('/api/settings/agent-models/restore', { agent }),
    apiKeys: () => get('/api/settings/api-keys'),
    createApiKey: (keyName: string) => post('/api/settings/api-keys', { keyName }),
    deleteApiKey: (keyId: string) => del(`/api/settings/api-keys/${keyId}`),
    toggleApiKey: (keyId: string, isActive: boolean) =>
      patch(`/api/settings/api-keys/${keyId}/toggle`, { isActive }),

    credentials: (type: string) => get(`/api/settings/credentials${query({ type })}`),
    createCredential: (payload: {
      credentialName: string;
      credentialType: string;
      credentialValue: string;
      description?: string;
    }) => post('/api/settings/credentials', payload),
    deleteCredential: (credentialId: string) => del(`/api/settings/credentials/${credentialId}`),
    toggleCredential: (credentialId: string, isActive: boolean) =>
      patch(`/api/settings/credentials/${credentialId}/toggle`, { isActive }),

    notificationPreferences: () => get('/api/settings/notification-preferences'),
    saveNotificationPreferences: (preferences: unknown) =>
      put('/api/settings/notification-preferences', preferences),

    push: {
      vapidPublicKey: () => get('/api/settings/push/vapid-public-key'),
      subscribe: (subscription: { endpoint?: string; keys?: unknown }) =>
        post('/api/settings/push/subscribe', subscription),
      unsubscribe: (endpoint: string) => post('/api/settings/push/unsubscribe', { endpoint }),
    },
  },

  plugins: {
    list: () => get('/api/plugins'),
    install: (url: string) => post('/api/plugins/install', { url }),
    uninstall: (name: string) => del(`/api/plugins/${encodeURIComponent(name)}`),
    update: (name: string) => post(`/api/plugins/${encodeURIComponent(name)}/update`),
    toggle: (name: string, enabled: boolean) =>
      put(`/api/plugins/${encodeURIComponent(name)}/enable`, { enabled }),
    // Plugin bundles/icons are fetched with auth headers and handed to the
    // browser as blobs, so a bare asset URL is never requested unauthenticated.
    asset: (pluginName: string, assetFile: string) => get(pluginAssetPath(pluginName, assetFile)),
    // Exposed so the icon cache can key on the resolved asset path.
    assetUrl: pluginAssetPath,
    rpc: (pluginName: string, method: string, path: string, body?: unknown) =>
      authenticatedFetch(
        `/api/plugins/${encodeURIComponent(pluginName)}/rpc/${String(path).replace(/^\//, '')}`,
        {
          method: method || 'GET',
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        },
      ),
  },

  browserUse: {
    status: () => get('/api/browser-use/status'),
    settings: () => get('/api/browser-use/settings'),
    saveSettings: (settings: unknown) => put('/api/browser-use/settings', settings),
    sessions: () => get('/api/browser-use/sessions'),
    stopSession: (sessionId: string) => post(`/api/browser-use/sessions/${sessionId}/stop`),
    deleteSession: (sessionId: string) => del(`/api/browser-use/sessions/${sessionId}`),
    installRuntime: () => post('/api/browser-use/runtime/install'),
  },

  voice: {
    health: () => get('/api/voice/health'),
    transcribe: (formData: FormData, headers: Record<string, string> = {}) =>
      authenticatedFetch('/api/voice/transcribe', {
        method: 'POST',
        headers,
        body: formData,
      }),
    tts: (text: string, options: ApiRequestOptions = {}) => post('/api/voice/tts', { text }, options),
  },

  system: {
    health: (signal: AbortSignal) => fetch('/health', { signal, cache: 'no-store' }),
    // Never send CloudCLI cookies, authorization or the workspace URL to the public release feed.
    xploreRelease: (signal: AbortSignal, previews = false) => fetch('https://api.github.com/repos/' + XPLORE_REPOSITORY
      + (previews ? '/releases?per_page=30' : '/releases/latest'), {
      signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error',
    }),
  },
};

/** Used by both chat composers to upload files once and reject incomplete upload responses before sending. */
export async function uploadChatAttachments(files: File[], options: ApiRequestOptions = {}): Promise<ChatAttachment[]> {
  if (files.length === 0) return [];
  const formData = new FormData();
  files.forEach((file) => formData.append('files', file));
  const response = await api.assets.uploadFiles(formData, options);
  if (!/\b(?:application\/json|[\w.-]+\+json)\b/i.test(response.headers.get('Content-Type') ?? '')) {
    const { status } = response;
    const message = status === 413 ? 'The upload is too large for the server. Try a smaller file or upload files separately.'
      : status === 401 || status === 403 ? 'Upload access was denied. Check your sign-in and try again.'
        : status >= 500 ? 'The upload service or gateway returned an error. Try again.'
          : 'The upload did not reach the expected server endpoint. Refresh the page and try again.';
    throw new ApiRequestError(`${message} (HTTP ${status})`, { status });
  }

  const result = await readApiJson<{ attachments: ChatAttachment[] }>(response);
  if (!Array.isArray(result.attachments) || result.attachments.length !== files.length
    || result.attachments.some((item) => !item || typeof item.path !== 'string' || !item.path.trim())) {
    throw new Error('File upload returned an incomplete result');
  }
  return result.attachments;
}

function supportsAndroidBridge(minorVersion: number): boolean {
  const match = navigator.userAgent.match(/CloudCLIAndroid\/(\d+)\.(\d+)/);
  return Boolean(match && (Number(match[1]) > 0 || Number(match[2]) >= minorVersion));
}

//----------------- WORKSPACE DOWNLOADS ------------

/** Chat, editor and file tree can hand a single file to the browser without buffering its bytes in the tab. */
export async function startBrowserDownload(projectId: string, filePath: string, signal?: AbortSignal): Promise<void> {
  const id = createUuid().replace(/-/g, '');
  const directory = `/api/file-tree/downloads/${id}`;
  const prepared = await post(directory + '/prepare', { projectId, path: filePath }, { signal, redirect: 'error' });
  if (!prepared.ok) throw new ApiRequestError('Could not prepare download', { status: prepared.status });
  const { size } = await prepared.json() as { size: number };
  // A navigation cannot add the API Authorization header. Verify its scoped cookie, proxy path and
  // attachment headers before triggering it, so a sign-in page cannot be saved as the requested file.
  const href = import.meta.env.BASE_URL.replace(/\/+$/, '') + directory + '/file';
  const check = await fetch(href, { method: 'HEAD', signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  if (!check.ok) throw new ApiRequestError('Browser download unavailable', { status: check.status });
  if (check.status !== 200 || !Number.isSafeInteger(size) || size < 0
    || check.headers.get('Content-Length') !== String(size)
    || !/^attachment(?:;|$)/i.test(check.headers.get('Content-Disposition') ?? '')) {
    throw new ApiRequestError('Unexpected browser download response', { status: 412 });
  }
  if (signal?.aborted) throw signal.reason;
  const link = document.createElement('a');
  link.href = href;
  link.download = filePath.split(/[\\/]/).pop() || 'file';
  link.referrerPolicy = 'no-referrer';
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); }
}

/** Bound each request so that a large file never relies on a single long-lived proxy connection. */
const DOWNLOAD_REQUEST_BYTES = 8 * 1024 * 1024;

/** Cancel a stalled read, independently of total transfer time or local disk speed. */
const DOWNLOAD_IDLE_MS = 45_000;

/** Retry temporary failures with backoff, without retrying an invalid path or a changed source. */
const DOWNLOAD_DELAYS = [500, 1_000, 2_000, 4_000, 8_000];

/**
 * Chat, the editor and the file tree consume a single byte stream. Only advance the
 * offset after enqueueing bytes, and pin every later request to the same revision.
 * The standard fetch helper revalidates the current login on every request.
 */
export async function readWorkspaceDownload(
  projectId: string, filePath: string, signal: AbortSignal = new AbortController().signal,
  onRetry?: (attempt: number) => void,
): Promise<Response> {
  let offset = 0;
  let total: number | undefined;
  let version: string | undefined;
  let end = -1;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let active: AbortController | undefined;
  let failures = 0;
  let resuming = false;
  let cancelled = false;
  const stop = () => active?.abort();
  const finish = () => {
    cancelled = true;
    signal.removeEventListener('abort', stop);
    stop();
  };
  const timed = async <T>(operation: () => Promise<T>) => {
    const timer = setTimeout(stop, DOWNLOAD_IDLE_MS);
    try { return await operation(); } finally { clearTimeout(timer); }
  };

  const open = async () => {
    active = new AbortController();
    const last = Math.min(offset + DOWNLOAD_REQUEST_BYTES, total ?? Infinity) - 1;
    const response = await timed(() => api.readFileBlob(projectId, filePath, {
      signal: active?.signal,
      headers: { Range: `bytes=${offset}-${last}`, ...(version && { 'If-Range': version }) },
    }));
    if (response.status === 416 && total === undefined && response.headers.get('Content-Range') === 'bytes */0') {
      finish();
      return new Response(new Uint8Array(0));
    }
    if (!response.ok) {
      throw new ApiRequestError('Workspace download failed', { status: response.status });
    }
    if (response.status === 200 && total === undefined && response.headers.has('X-CloudCLI-File-Size')) {
      // During a rolling deployment a previous server may ignore Range.
      if (!response.body) finish();
      return response;
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
    const etag = response.headers.get('ETag');
    const size = Number(match?.[3]);
    const limit = Number(match?.[2]);
    if (response.status !== 206 || !response.body || !match || Number(match[1]) !== offset
      || !Number.isSafeInteger(size) || limit !== Math.min(size - 1, last) || limit < offset
      || !etag || etag.startsWith('W/') || (total !== undefined && (size !== total || etag !== version))) {
      throw new ApiRequestError('File changed or invalid range response', { status: 412 });
    }
    version = etag;
    total = size;
    end = limit;
    reader = response.body.getReader();
    return undefined;
  };

  const retry = async (error: unknown) => {
    stop();
    reader = undefined;
    if (signal.aborted || cancelled) throw signal.reason ?? error;
    if (error instanceof ApiRequestError && error.status < 500 && ![408, 429].includes(error.status)) throw error;
    if (failures >= DOWNLOAD_DELAYS.length) throw new ApiRequestError('Download interrupted', { status: 0 });
    const delay = DOWNLOAD_DELAYS[failures++];
    resuming = true;
    onRetry?.(failures);
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delay);
      signal.addEventListener('abort', abort, { once: true });
    });
  };

  if (signal.aborted) throw signal.reason;
  signal.addEventListener('abort', stop, { once: true });
  try {
    while (total === undefined) {
      try {
        const fallback = await open();
        if (fallback) return fallback;
      } catch (error) { await retry(error); }
    }
    const length = total;
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      async pull(controller) {
        try {
          while (offset < length) {
            if (signal.aborted || cancelled) throw signal.reason;
            try {
              if (!reader) await open();
              const next = await timed(() => reader!.read());
              if (next.done || !next.value.byteLength) throw new Error('Incomplete range');
              if (offset + next.value.byteLength > end + 1) {
                throw new ApiRequestError('Invalid download length', { status: 412 });
              }
              controller.enqueue(next.value as Uint8Array<ArrayBuffer>);
              offset += next.value.byteLength;
              if (resuming) { onRetry?.(0); resuming = false; }
              if (offset === end + 1) {
                failures = 0;
                reader = undefined;
                stop();
              }
              return;
            } catch (error) { await retry(error); }
          }
          controller.close();
          finish();
        } catch (error) { finish(); controller.error(error); }
      },
      cancel: finish,
    });
    return new Response(body, { headers: { 'X-CloudCLI-File-Size': String(total), 'Content-Type': 'application/octet-stream' } });
  } catch (error) { finish(); throw error; }
}

// ---------------------------

/** Routes a project file to the Android system save dialog when running inside the app. */
export function saveWorkspaceFileOnAndroid(projectId: string, filePath: string): 'started' | 'unsupported' | 'failed' | null {
  if (!/CloudCLIAndroid\//.test(navigator.userAgent)) return null;
  if (!supportsAndroidBridge(8)) return 'unsupported';
  const base = import.meta.env.BASE_URL.replace(/\/+$/, '');
  const url = new URL(base + fileContentPath(projectId, filePath), window.location.origin);
  const token = getStoredAuthToken();
  const result = window.prompt('cloudcli:download', JSON.stringify({ url: url.href, token }));
  return result === 'started' ? 'started' : 'failed';
}

/** Writes a generated export to the project so Android can use its authenticated device picker. */
export async function uploadWorkspaceExport(projectId: string, file: File): Promise<string> {
  const body = new FormData();
  body.append('targetPath', 'data/exports');
  body.append('requestedFileCount', '1');
  body.append('files', file);
  body.append('relativePaths', JSON.stringify([file.name]));
  const response = await authenticatedFetch(api.uploadFilesUrl(projectId), { method: 'POST', body });
  const result = await readApiJson<{ files: { path: string }[] }>(response);
  if (!result.files[0]?.path) throw new Error('Export file was not saved');
  return result.files[0].path;
}

/** Used by device settings and auth synchronization to detect APK versions with a native notification receiver. */
export function supportsAndroidNotifications(): boolean {
  return supportsAndroidBridge(4);
}

/** Loads the deployment-managed public server directory without attaching account credentials. */
export function readWebServerDirectory(signal: AbortSignal): Promise<Response> {
  return fetch(`${import.meta.env.BASE_URL}cloudcli-servers.json`, {
    cache: 'no-store',
    credentials: 'omit',
    signal,
  });
}

/** Used by the sidebar to detect Android builds with the native server picker. */
export function supportsAndroidServerPicker(): boolean {
  return supportsAndroidBridge(5);
}

/** Opens Android's local server list from the trusted workspace page. */
export function openAndroidServerPicker(): boolean {
  return supportsAndroidServerPicker() && window.prompt('cloudcli:servers', '') === 'opened';
}

/** Sends the workspace's recent session label to Android's private server profile. Auth clears it on sign-out. */
export function reportAndroidRecentSession(title: string | null): void {
  if (supportsAndroidBridge(6)) window.prompt('cloudcli:recent-session', JSON.stringify({ title }));
}

/** Used by notification settings/auth lifecycle to access the selected server's origin-checked Android bridge; credentials never enter a URL. */
export function androidNotificationRequest(action: string, extra: Record<string, unknown> = {}): AndroidNotificationState {
  if (!supportsAndroidNotifications()) throw new Error('Android notifications require CloudCLI APK 0.4 or newer.');
  const raw = window.prompt('cloudcli:notifications', JSON.stringify({ action, ...(action === 'start' || action === 'sync' ? { token: getStoredAuthToken() } : {}), ...extra }));
  const state = JSON.parse(raw || '{}') as AndroidNotificationState;
  if (state.error) throw new Error(state.error);
  return state;
}

// ---------------------------

//----------------- VOICE TRANSCRIPTION AND SPEECH ------------

/**
 * Builds a URL against the user's own OpenAI-compatible voice endpoint. Private to the
 * voice helpers below, which bypass the CloudCLI proxy when a base URL is configured.
 */
function voiceDirectUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/$/, '')}${path}`;
}

/**
 * Serializes the active voice configuration so callers can detect a settings change and
 * drop cached synthesized audio.
 */
export function voiceConfigSignature(): string {
  return JSON.stringify(readVoiceConfig());
}

/**
 * Transcribes recorded audio, posting directly to the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise going through the CloudCLI voice proxy.
 */
export function transcribeVoice(blob: Blob, filename: string): Promise<Response> {
  const config = readVoiceConfig();
  const body = new FormData();

  if (config.baseUrl.trim()) {
    body.append('file', blob, filename);
    body.append('model', config.sttModel || 'whisper-1');
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/transcriptions'), {
      method: 'POST',
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      body,
    });
  }

  body.append('audio', blob, filename);
  return api.voice.transcribe(body, voiceConfigHeaders());
}

/**
 * Synthesizes speech for the given text, using the user's configured OpenAI-compatible
 * endpoint when one is set and otherwise the CloudCLI voice proxy.
 */
export function synthesizeVoice(text: string, signal: AbortSignal): Promise<Response> {
  const config = readVoiceConfig();

  if (config.baseUrl.trim()) {
    return fetch(voiceDirectUrl(config.baseUrl.trim(), '/audio/speech'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: config.ttsModel || 'tts-1',
        voice: config.ttsVoice || 'alloy',
        input: text,
        ...(config.ttsFormat.trim() ? { response_format: config.ttsFormat.trim() } : {}),
      }),
      signal,
    });
  }

  return api.voice.tts(text, { headers: voiceConfigHeaders(), signal });
}

//----------------- OWNER HOST MANAGEMENT ------------
/** Snapshot for the host panel. Capacities are bytes, percentages range from 0 to 100. */
export type HostSnapshot = {
  host: string; time: number; cpu: number;
  memory: { total: number; used: number }; disk: { total: number; used: number };
  gpu: { name: string; usage: number | null; temperature: number | null } | null;
};

/** Load a fresh sample only while the owner is viewing the resource dashboard. */
export async function readHostSnapshot(signal: AbortSignal): Promise<HostSnapshot> {
  const res = await authenticatedFetch('/api/host-metrics', { signal });
  if (!res.ok) throw new Error(res.status === 403 ? '仅工作台所有者可查看' : '暂时无法获取服务器状态');
  return res.json();
}

/** Manage the short-lived HTTP-only cookie for the embedded Cockpit browser. */
export async function manageHostPanel(action: 'open' | 'renew' | 'close') {
  const res = await authenticatedFetch('/host-panel/_session/' + action, { method: 'POST', keepalive: action === 'close' });
  if (!res.ok) throw new Error('无法连接管理面板，请使用 HTTPS 或 SSH 入口重试');
}
