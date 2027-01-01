import assert from 'node:assert/strict';

import { afterEach, beforeEach, test, vi } from 'vitest';

/**
 * Drafts moved out of the browser and into auth.db so a message half-typed on
 * one device can be finished on another — the case the composer could not serve
 * at all before, because a draft only existed on the machine it was typed on.
 *
 * Each test loads a fresh module copy, because the store reads its localStorage
 * mirror once at module scope.
 */

type SavedDraft = { scope: string; text: string; queuedMessage?: unknown };

const savedDrafts: SavedDraft[] = [];
const deletedScopes: string[] = [];
let serverDrafts: unknown[] = [];
let draftsRequestFailed = false;
let holdSave: Promise<Response> | undefined;
let holdRead: Promise<Response> | undefined;

vi.mock('@/shared/api', () => ({
  api: {
    user: {
      drafts: async () => {
        if (holdRead) return holdRead;
        if (draftsRequestFailed) {
          throw new Error('offline');
        }
        return new Response(JSON.stringify({ success: true, drafts: serverDrafts }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
      saveDraft: async (scope: string, draft: { text: string; queuedMessage?: unknown }) => {
        savedDrafts.push({ scope, ...draft });
        if (holdSave) return holdSave;
        return new Response('{}', { status: 200 });
      },
      deleteDraft: async (scope: string) => {
        deletedScopes.push(scope);
        return new Response('{}', { status: 200 });
      },
    },
  },
}));

const loadStore = async () => {
  vi.resetModules();
  return import('@/shared/chatDrafts');
};

beforeEach(() => {
  localStorage.clear();
  savedDrafts.length = 0;
  deletedScopes.length = 0;
  serverDrafts = [];
  draftsRequestFailed = false;
  holdSave = undefined;
  holdRead = undefined;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test('a draft is readable synchronously and reaches the server after the debounce', async () => {
  const store = await loadStore();

  store.writeDraftText('session-a', 'half a thought');

  assert.equal(store.readDraftText('session-a'), 'half a thought');
  assert.deepEqual(savedDrafts, [], 'the request must not fire on every keystroke');

  await vi.advanceTimersByTimeAsync(1_500);
  assert.deepEqual(savedDrafts, [
    { scope: 'session-a', text: 'half a thought', queuedMessage: null },
  ]);
});

test('editing preserves the snapshot, and offline reload restores only the changed scopes', async () => {
  const snapshot = JSON.stringify({ a: { text: 'old' }, b: { text: 'delete me' }, c: { text: 'unchanged' } });
  localStorage.setItem('chat-drafts', snapshot);
  const store = await loadStore();
  store.writeDraftText('a', 'n');
  store.writeDraftText('a', 'new');
  store.writeDraftText('b', '');
  assert.equal(localStorage.getItem('chat-drafts'), snapshot);
  assert.equal(localStorage.getItem('chat-drafts:edit:a'), 'new');
  assert.equal(localStorage.getItem('chat-drafts:edit:b'), '');
  draftsRequestFailed = true;
  const restored = await loadStore();
  await restored.hydrateChatDrafts();
  assert.equal(restored.readDraftText('a'), 'new');
  assert.equal(restored.readDraftText('b'), '');
  assert.equal(restored.readDraftText('c'), 'unchanged');
  restored.resetChatDrafts();
  assert.equal(localStorage.length, 0);
});

test('compaction after a save leaves a newer edit from another tab intact', async () => {
  const store = await loadStore();
  store.writeDraftText('a', 'first');
  store.writeDraftText('b', 'second');
  localStorage.setItem('chat-drafts:edit:a', 'another tab');
  await vi.advanceTimersByTimeAsync(1100);
  assert.equal(localStorage.getItem('chat-drafts:edit:b'), null);
  const restored = await loadStore();
  assert.equal(restored.readDraftText('a'), 'another tab');
  assert.equal(restored.readDraftText('b'), 'second');
});

test('each session keeps its own draft', async () => {
  const store = await loadStore();

  store.writeDraftText('session-a', 'for A');
  store.writeDraftText('session-b', 'for B');

  assert.equal(store.readDraftText('session-a'), 'for A');
  assert.equal(store.readDraftText('session-b'), 'for B');
});

test('a chat with no session yet is scoped to its project', async () => {
  const store = await loadStore();

  store.writeDraftText('project:p1', 'unsent');

  assert.equal(store.readDraftText('project:p1'), 'unsent');
  assert.equal(store.readDraftText('session-a'), '');
});

test('clearing a draft deletes it on the server instead of storing an empty one', async () => {
  const store = await loadStore();
  store.writeDraftText('session-a', 'typed');
  await vi.advanceTimersByTimeAsync(1_500);
  savedDrafts.length = 0;

  store.writeDraftText('session-a', '');
  await vi.advanceTimersByTimeAsync(1_500);

  assert.deepEqual(savedDrafts, []);
  assert.deepEqual(deletedScopes, ['session-a']);
});

test('a draft written in one page load is readable synchronously in the next', async () => {
  const first = await loadStore();
  first.writeDraftText('session-a', 'survives a reload');

  // No hydrate: this is the first paint of the next load, before any request
  // could have resolved.
  const second = await loadStore();
  assert.equal(second.readDraftText('session-a'), 'survives a reload');
});

test('hydrate brings in a draft typed on another device', async () => {
  serverDrafts = [{ scope: 'session-a', text: 'typed on the laptop', queuedMessage: null }];

  const store = await loadStore();
  await store.hydrateChatDrafts();

  assert.equal(store.readDraftText('session-a'), 'typed on the laptop');
});

test('hydrate removes a mirrored queue after the server claims it', async () => {
  const store = await loadStore();
  store.writeQueuedMessage('session-a', { content: 'server-owned queue' });
  assert.equal(store.readQueuedMessage('session-a')?.content, 'server-owned queue');

  serverDrafts = [];
  await store.hydrateChatDrafts();

  assert.equal(store.readQueuedMessage('session-a'), null);
});

test('hydrate does not overwrite a scope the user is typing into right now', async () => {
  serverDrafts = [{ scope: 'session-a', text: 'stale server copy', queuedMessage: null }];

  const store = await loadStore();
  store.writeDraftText('session-a', 'what I am writing');
  await store.hydrateChatDrafts();

  assert.equal(store.readDraftText('session-a'), 'what I am writing');
});

test('a failed hydrate keeps the mirrored draft rather than blanking the composer', async () => {
  const store = await loadStore();
  store.writeDraftText('session-a', 'local work');
  await vi.advanceTimersByTimeAsync(1_500);

  draftsRequestFailed = true;
  await store.hydrateChatDrafts();

  assert.equal(store.readDraftText('session-a'), 'local work');
});

test('a switch during an in-flight save keeps the text and serializes a later edit', async () => {
  const store = await loadStore();
  let release!: (response: Response) => void;
  holdSave = new Promise(resolve => { release = resolve; });
  store.writeDraftText('a', 'first');
  await vi.advanceTimersByTimeAsync(1100);
  await store.hydrateChatDrafts();
  assert.equal(store.readDraftText('a'), 'first');
  store.writeDraftText('a', 'second');
  await vi.advanceTimersByTimeAsync(1100);
  assert.equal(savedDrafts.length, 1);
  holdSave = undefined;
  release(new Response('{}'));
  await vi.advanceTimersByTimeAsync(5);
  assert.deepEqual(savedDrafts.map(row => row.text), ['first', 'second']);
  assert.equal(store.readDraftText('a'), 'second');
});

test('an older GET cannot replace a draft which was saved after the read started', async () => {
  const store = await loadStore();
  let resolveRead!: (response: Response) => void;
  holdRead = new Promise(resolve => { resolveRead = resolve; });
  const read = store.hydrateChatDrafts();
  store.writeDraftText('a', 'newer');
  await vi.advanceTimersByTimeAsync(1100);
  resolveRead(Response.json({ drafts: [{ scope: 'a', text: 'old' }] }));
  await read;
  assert.equal(store.readDraftText('a'), 'newer');
});

test('a failed save survives switching and reloading until manual retry succeeds', async () => {
  const store = await loadStore();
  holdSave = Promise.resolve(new Response('{}', { status: 503 }));
  store.writeDraftText('a', '草稿');
  await vi.advanceTimersByTimeAsync(1100);
  await store.hydrateChatDrafts();
  assert.equal(store.readDraftText('a'), '草稿');
  const restored = await loadStore();
  await restored.hydrateChatDrafts();
  assert.equal(restored.draftSaveFailed('a'), true);
  assert.equal(restored.readDraftText('a'), '草稿');
  holdSave = undefined;
  restored.retryDraftSave('a');
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(restored.draftSaveFailed('a'), false);
  assert.equal(savedDrafts.length, 2);
  serverDrafts = [{ scope: 'a', text: 'from another device' }];
  await restored.hydrateChatDrafts();
  assert.equal(restored.readDraftText('a'), 'from another device');
});

test('a matching server copy confirms a restored draft or deletion without resending', async () => {
  localStorage.setItem('chat-drafts', JSON.stringify({
    a: { text: 'received', unsynced: true },
    b: { text: '', unsynced: true },
  }));
  const store = await loadStore();
  serverDrafts = [{ scope: 'a', text: 'received' }, { scope: 'b', text: 'stale' }];
  await store.hydrateChatDrafts();
  assert.equal(store.draftSaveFailed('a'), false);
  assert.equal(store.draftSaveFailed('b'), true);
  assert.equal(store.readDraftText('b'), '');
  serverDrafts = [{ scope: 'a', text: 'edited elsewhere' }];
  await store.hydrateChatDrafts();
  assert.equal(store.readDraftText('a'), 'edited elsewhere');
  assert.equal(store.draftSaveFailed('b'), false);
  assert.deepEqual(savedDrafts, []);
  assert.deepEqual(deletedScopes, []);
});

test('signing out invalidates old save and read completions', async () => {
  const store = await loadStore();
  let release!: (response: Response) => void;
  holdSave = new Promise(resolve => { release = resolve; });
  store.writeDraftText('a', 'private');
  await vi.advanceTimersByTimeAsync(1100);
  serverDrafts = [{ scope: 'b', text: 'private' }];
  const read = store.hydrateChatDrafts();
  store.resetChatDrafts();
  release(new Response('{}', { status: 503 }));
  await read;
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(store.draftSaveFailed('a'), false);
  assert.equal(store.readDraftText('b'), '');
  assert.equal(localStorage.getItem('chat-drafts'), null);
});

test('a queued message round-trips alongside the draft text', async () => {
  const store = await loadStore();

  store.writeDraftText('session-a', 'still editing');
  store.writeQueuedMessage('session-a', { content: 'send this next', attachments: [] });

  assert.equal(store.readDraftText('session-a'), 'still editing');
  assert.deepEqual(store.readQueuedMessage('session-a'), {
    content: 'send this next',
    attachments: [],
  });
  assert.equal(savedDrafts.length, 1, 'queue actions persist without waiting for the draft debounce');
  assert.deepEqual(savedDrafts, [{
    scope: 'session-a',
    text: 'still editing',
    queuedMessage: { content: 'send this next', attachments: [] },
  }]);
});

test('a queued message with neither text nor attachments reads as absent', async () => {
  const store = await loadStore();

  store.writeQueuedMessage('session-a', { content: '   ', attachments: [] });

  assert.equal(store.readQueuedMessage('session-a'), null);
});

test('legacy image-only descriptors are still readable as attachments', async () => {
  const store = await loadStore();

  store.writeQueuedMessage('session-a', { content: '', images: [{ name: 'shot.png' }] });

  assert.deepEqual(store.readQueuedMessage('session-a')?.attachments, [{ name: 'shot.png' }]);
});

test('restoring a queued draft with no text preserves attachments and ignores empty records', async () => {
  localStorage.setItem('chat-drafts', JSON.stringify({
    'attachment-only': { queuedMessage: { images: [{ name: 'shot.png' }] } },
    'empty-queue': { queuedMessage: {} },
  }));

  const store = await loadStore();

  assert.equal(store.readQueuedMessage('attachment-only')?.content, '');
  assert.deepEqual(store.readQueuedMessage('attachment-only')?.attachments, [{ name: 'shot.png' }]);
  assert.equal(store.readQueuedMessage('empty-queue'), null);
});

test('clearing the queued message leaves the draft text alone', async () => {
  const store = await loadStore();
  store.writeDraftText('session-a', 'keep me');
  store.writeQueuedMessage('session-a', { content: 'queued' });

  store.clearQueuedMessage('session-a');

  assert.equal(store.readQueuedMessage('session-a'), null);
  assert.equal(store.readDraftText('session-a'), 'keep me');
});

test('subscribers are notified on a write', async () => {
  const store = await loadStore();
  const listener = vi.fn();
  const unsubscribe = store.subscribeToChatDrafts(listener);

  store.writeDraftText('session-a', 'typed');
  assert.equal(listener.mock.calls.length, 1);

  // Writing the same text again changes nothing, so nobody is woken.
  store.writeDraftText('session-a', 'typed');
  assert.equal(listener.mock.calls.length, 1);

  unsubscribe();
  store.writeDraftText('session-a', 'more');
  assert.equal(listener.mock.calls.length, 1);
});

test('reset clears the drafts so the next user does not see them', async () => {
  const store = await loadStore();
  store.writeDraftText('session-a', 'private');

  store.resetChatDrafts();

  assert.equal(store.readDraftText('session-a'), '');
  assert.equal(localStorage.getItem('chat-drafts'), null);
});
