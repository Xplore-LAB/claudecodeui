import { api } from '@/shared/api';
import type { QueuedSendOptions } from '@/shared/types';

/**
 * Unsent composer text and queued messages, stored in `auth.db` rather than in
 * the browser.
 *
 * This is what lets a message half-typed on a laptop be finished on a phone —
 * the case the composer previously could not serve at all, because a draft only
 * existed on the machine it was typed on. As with the preference store, a
 * localStorage mirror shows the draft on first paint and keeps local edits
 * until the server acknowledges them.
 *
 * A scope is a session id, or `project:<projectId>` for a chat that has not
 * been sent yet and so has no session. Drafts used to be keyed by project
 * alone, which meant every session in a project shared one draft.
 */

/** A queued message as it is stored: text plus the send options it was composed under. */
export type StoredQueuedMessage = {
  content: string;
  /** Lets a queued text attachment be reopened as an editable draft. */
  originalDraft?: string;
  options?: QueuedSendOptions;
  /** Legacy image-only descriptors retained for queued draft compatibility. */
  images?: unknown[];
  /**
   * JSON-safe descriptors returned by POST /api/assets/files. Unlike browser
   * File objects, they can follow a queued message across session switches.
   */
  attachments?: unknown[];
};

type DraftRecord = {
  text: string;
  queuedMessage: StoredQueuedMessage | null;
};

/** Fired after any draft changes, from a local write or from a hydrate. */
export const CHAT_DRAFTS_CHANGED_EVENT = 'chat-drafts:changed';

const MIRROR_STORAGE_KEY = 'chat-drafts';
// One synchronous write per edited scope. Unrelated conversations stay in the
// last complete snapshot until the save response or the next hydration.
const EDIT_PREFIX = 'chat-drafts:edit:';
const mirroredEdits = new Map<string, string>();

/**
 * Longer than the preference debounce: this fires on every keystroke, and a
 * draft is only ever read back on a reload or a device switch, so trading a
 * little latency for far fewer requests is the right side of the trade.
 */
const SERVER_WRITE_DEBOUNCE_MS = 1_000;

const EMPTY_DRAFT: DraftRecord = { text: '', queuedMessage: null };

const listeners = new Set<() => void>();

let drafts = new Map<string, DraftRecord>();
// Separate the debounce queue from unacknowledged saves so a late read cannot replace local edits.
const pendingScopes = new Set<string>();
const writingScopes = new Set<string>();
const failedScopes = new Set<string>();
let storeGeneration = 0;
let readSequence = 0;
let activeReadGuards = new Set<string>();
let serverWriteTimer: ReturnType<typeof setTimeout> | null = null;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

const isEmptyDraft = (draft: DraftRecord): boolean => (
  draft.text === '' && draft.queuedMessage === null
);

function readMirror(): Map<string, DraftRecord> {
  try {
    const raw = localStorage.getItem(MIRROR_STORAGE_KEY);
    if (!raw) {
      return new Map();
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      return new Map();
    }

    const restored = new Map<string, DraftRecord>();
    for (const [scope, value] of Object.entries(parsed)) {
      if (!isRecord(value)) {
        continue;
      }
      if (value.unsynced === true) {
        failedScopes.add(scope);
        if (value.text === '' && !value.queuedMessage) continue;
      }
      restored.set(scope, {
        text: typeof value.text === 'string' ? value.text : '',
        queuedMessage: isRecord(value.queuedMessage)
          ? (value.queuedMessage as StoredQueuedMessage)
          : null,
      });
    }
    return restored;
  } catch {
    return new Map();
  }
}

function editKeys(): string[] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(EDIT_PREFIX)) keys.push(key);
  }
  return keys;
}

function restoreEdits(): void {
  try {
    for (const key of editKeys()) {
      const scope = key.slice(EDIT_PREFIX.length);
      const text = localStorage.getItem(key);
      if (!scope || text === null) continue;
      mirroredEdits.set(scope, text);
      failedScopes.add(scope);
      // Empty text is a pending deletion. Never resurrect the old snapshot.
      if (text) drafts.set(scope, { text, queuedMessage: null });
      else drafts.delete(scope);
    }
  } catch { /* Private browsing may disable local storage. */ }
}

function persistTextEdit(scope: string, text: string): void {
  try {
    localStorage.setItem(EDIT_PREFIX + scope, text);
    mirroredEdits.set(scope, text);
  } catch {
    // Replacing the old snapshot may still fit when an additional key does not.
    writeMirror();
  }
}

function writeMirror(): void {
  try {
    const mirror = new Map<string, DraftRecord & { unsynced?: boolean }>(drafts);
    for (const scope of [...pendingScopes, ...writingScopes, ...failedScopes]) {
      const draft = drafts.get(scope) ?? EMPTY_DRAFT;
      // A new page must not replay a queued command whose delivery is unknown.
      if (!draft.queuedMessage) mirror.set(scope, { ...draft, unsynced: true });
    }
    localStorage.setItem(MIRROR_STORAGE_KEY, JSON.stringify(Object.fromEntries(mirror)));
    // Compact only after the snapshot succeeds. Do not remove newer typing in
    // another tab when an older network request finishes in this one.
    for (const [scope, text] of mirroredEdits) {
      const key = EDIT_PREFIX + scope;
      if (localStorage.getItem(key) === text) localStorage.removeItem(key);
    }
    mirroredEdits.clear();
  } catch {
    // A full localStorage costs the first-paint restore, not the draft: the
    // server copy is authoritative and arrives on hydrate.
  }
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(CHAT_DRAFTS_CHANGED_EVENT));
  }
}

async function saveScope(scope: string): Promise<void> {
  const generation = storeGeneration;
  const draft = drafts.get(scope);
  pendingScopes.delete(scope);
  writingScopes.add(scope);
  let ok = false;
  try {
    const response = !draft || isEmptyDraft(draft)
      ? await api.user.deleteDraft(scope)
      : await api.user.saveDraft(scope, draft);
    ok = response.ok;
  } catch {
    // Failed writes stay local until a user edits or explicitly retries.
  }
  if (generation !== storeGeneration) return;
  writingScopes.delete(scope);
  if (pendingScopes.has(scope)) {
    // Keep writes to one session ordered even if the first request outlives the debounce.
    if (serverWriteTimer === null) void saveScope(scope);
    return;
  }
  if (!ok) failedScopes.add(scope);
  writeMirror();
  if (!ok) notifyListeners();
}

/** True while a draft saved locally still needs the user's attention. */
export function draftSaveFailed(scope: string): boolean {
  return failedScopes.has(scope) && !drafts.get(scope)?.queuedMessage;
}

/** Retry only a draft save. Never dispatch a queued message again after a lost response. */
export function retryDraftSave(scope: string): void {
  if (drafts.get(scope)?.queuedMessage || !failedScopes.delete(scope)) return;
  activeReadGuards.add(scope);
  void saveScope(scope);
  notifyListeners();
}

function flushServerWrites(): void {
  serverWriteTimer = null;
  for (const scope of [...pendingScopes]) {
    if (!writingScopes.has(scope)) void saveScope(scope);
  }
}

function queueServerWrite(scope: string): void {
  activeReadGuards.add(scope);
  failedScopes.delete(scope);
  pendingScopes.add(scope);

  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
  }
  serverWriteTimer = setTimeout(flushServerWrites, SERVER_WRITE_DEBOUNCE_MS);
}

function flushServerWritesNow(): void {
  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
    serverWriteTimer = null;
  }
  flushServerWrites();
}

function updateDraft(scope: string, update: Partial<DraftRecord>): void {
  const current = drafts.get(scope) ?? EMPTY_DRAFT;
  const next: DraftRecord = { ...current, ...update };

  if (next.text === current.text && next.queuedMessage === current.queuedMessage) {
    return;
  }

  if (isEmptyDraft(next)) drafts.delete(scope);
  else drafts.set(scope, next);

  queueServerWrite(scope);
  if ('queuedMessage' in update || next.queuedMessage) writeMirror();
  else persistTextEdit(scope, next.text);
  notifyListeners();
}

/** Reads one scope's composer text, synchronously, for the first render. */
export function readDraftText(scope: string): string {
  return drafts.get(scope)?.text ?? '';
}

export function writeDraftText(scope: string, text: string): void {
  updateDraft(scope, { text });
}

export function readQueuedMessage(scope: string): StoredQueuedMessage | null {
  const queued = drafts.get(scope)?.queuedMessage ?? null;
  if (!queued) {
    return null;
  }

  const content = typeof queued.content === 'string' ? queued.content : '';
  const attachments = Array.isArray(queued.attachments)
    ? queued.attachments
    : Array.isArray(queued.images)
      ? queued.images
      : [];

  // A queued message with neither text nor attachments has nothing to send.
  return content.trim() || attachments.length > 0
    ? { ...queued, content, attachments }
    : null;
}

export function writeQueuedMessage(scope: string, message: StoredQueuedMessage): void {
  updateDraft(scope, { queuedMessage: message });
  // Queueing is a send-like action, so persist it before the tab can close.
  flushServerWritesNow();
}

export function clearQueuedMessage(scope: string): void {
  updateDraft(scope, { queuedMessage: null });
  // Editing or cancelling must beat the server's next dispatcher poll.
  flushServerWritesNow();
}

/** Subscribes to any draft change; returns the unsubscribe function. */
export function subscribeToChatDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Loads the server's drafts and adopts them as the source of truth.
 *
 * Guard edits that were not acknowledged when this read began, and edits
 * made while the read was in flight.
 */
export async function hydrateChatDrafts(): Promise<void> {
  const readId = ++readSequence;
  const previouslyFailed = new Set(failedScopes);
  const guarded = new Set([...pendingScopes, ...writingScopes, ...failedScopes]);
  // The dispatcher may already have claimed a queued message. Never restore that
  // command from the mirror just because the preceding save is still in flight.
  for (const scope of guarded) {
    if (drafts.get(scope)?.queuedMessage && !drafts.get(scope)?.text) guarded.delete(scope);
  }
  activeReadGuards = guarded;
  let serverDrafts: Array<{ scope?: unknown; text?: unknown; queuedMessage?: unknown }> = [];

  try {
    const response = await api.user.drafts();
    if (!response.ok) {
      return;
    }

    const payload = (await response.json()) as { drafts?: unknown };
    if (!Array.isArray(payload.drafts)) {
      return;
    }
    serverDrafts = payload.drafts as typeof serverDrafts;
  } catch (error) {
    // Keep the mirror: an offline load must still show what was typed here.
    console.error('Failed to load chat drafts:', error);
    return;
  }

  if (readId !== readSequence) return;
  const merged = new Map<string, DraftRecord>();
  for (const draft of serverDrafts) {
    const scope = typeof draft.scope === 'string' ? draft.scope : '';
    if (!scope) {
      continue;
    }

    merged.set(scope, {
      text: typeof draft.text === 'string' ? draft.text : '',
      queuedMessage: isRecord(draft.queuedMessage)
        ? (draft.queuedMessage as StoredQueuedMessage)
        : null,
    });
  }

  // Keep edits and deletions that were unconfirmed at any time during this read.
  for (const scope of guarded) {
    const pending = drafts.get(scope);
    const remote = merged.get(scope);
    // The write may have succeeded even if the tab closed before the response.
    if (previouslyFailed.has(scope) && !pending?.queuedMessage && !remote?.queuedMessage
      && pending?.text === remote?.text) {
      failedScopes.delete(scope);
    }
    if (pending) merged.set(scope, pending);
    else merged.delete(scope);
  }

  drafts = merged;
  writeMirror();
  notifyListeners();
}

/** Drops every cached draft on sign-out, so the next user sees none of them. */
export function resetChatDrafts(): void {
  storeGeneration++;
  readSequence++;
  activeReadGuards.clear();
  writingScopes.clear();
  failedScopes.clear();
  drafts = new Map();
  mirroredEdits.clear();
  pendingScopes.clear();
  if (serverWriteTimer !== null) {
    clearTimeout(serverWriteTimer);
    serverWriteTimer = null;
  }
  try {
    localStorage.removeItem(MIRROR_STORAGE_KEY);
    for (const key of editKeys()) localStorage.removeItem(key);
  } catch {
    // The in-memory copy is already cleared, which is what readers use.
  }
  notifyListeners();
}

// Read at module load rather than on first use, because the composer's initial
// input value is a `useState` initializer that runs before any effect.
if (typeof localStorage !== 'undefined') {
  drafts = readMirror();
  restoreEdits();
}
