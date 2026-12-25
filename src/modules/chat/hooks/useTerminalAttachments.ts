import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { uploadChatAttachments } from '@/shared/api';
import { MAX_ATTACHMENT_COUNT } from '@/shared/constants';
import type { ChatAttachment } from '@/shared/types';
import { createUuid } from '@/shared/utils';

type PendingAttachment = { id: string; file?: File; uploaded?: ChatAttachment; draftKey?: string };
// Browser Files must survive keyed composer remounts when switching sessions.
// Only uploaded descriptors can survive a reload; retain those in this tab.
const pending = new Map<string, PendingAttachment[]>();
// A session switch during an upload must not upload the same Files again.
const uploads = new Map<string, { ids: string[]; promise: Promise<ChatAttachment[]> }>();
const listeners = new Set<() => void>();
const empty: PendingAttachment[] = [];
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const storageKey = (sessionId: string) => `terminal-attachments:${sessionId}`;

function read(sessionId: string): PendingAttachment[] {
  const existing = pending.get(sessionId);
  if (existing) return existing;
  let restored: PendingAttachment[] = [];
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey(sessionId)) || '[]');
    if (Array.isArray(saved)) restored = saved.filter((item): item is PendingAttachment =>
      typeof item?.id === 'string' && typeof item.uploaded?.path === 'string').slice(0, MAX_ATTACHMENT_COUNT + 1);
  } catch { /* Files still work in-memory when storage is unavailable. */ }
  pending.set(sessionId, restored);
  return restored;
}

function write(sessionId: string, entries: PendingAttachment[]): void {
  pending.set(sessionId, entries);
  try {
    const uploaded = entries.filter((entry) => entry.uploaded).map(({ id, uploaded: attachment, draftKey }) => ({ id, uploaded: attachment, draftKey }));
    if (uploaded.length) sessionStorage.setItem(storageKey(sessionId), JSON.stringify(uploaded));
    else sessionStorage.removeItem(storageKey(sessionId));
  } catch { /* The mounted tab still retains its uploaded descriptors. */ }
  listeners.forEach((listener) => listener());
}

/** Used by both composer transports to retain one attachment selection while terminal ownership is discovered or changes, and reuse uploads on retries. */
export function useTerminalAttachments(sessionId: string) {
  const snapshot = useSyncExternalStore(subscribe, () => read(sessionId), () => empty);
  const entries = useMemo(() => snapshot.filter((entry) => !entry.draftKey), [snapshot]);
  const files = useMemo(() => entries.flatMap((entry) => entry.file ? [entry.file] : []), [entries]);
  const setFiles = useCallback((update: File[] | ((current: File[]) => File[])) => {
    const existing = read(sessionId);
    const current = existing.filter((entry) => !entry.draftKey);
    const currentFiles = current.flatMap((entry) => entry.file ? [entry.file] : []);
    const nextFiles = typeof update === 'function' ? update(currentFiles) : update;
    if (current.length === nextFiles.length && nextFiles.every((file, index) => current[index].file === file)) return;
    // Reuse ids and upload receipts for retained Files; removing a File must not keep its old receipt.
    const retained = new Map(current.filter((entry) => entry.file).map((entry) => [entry.file!, entry]));
    write(sessionId, [
      ...nextFiles.map((file) => retained.get(file) ?? { id: createUuid(), file }),
      ...existing.filter((entry) => entry.draftKey),
    ]);
  }, [sessionId]);
  return {
    entries, files, setFiles,
    add(files: File[]) {
      write(sessionId, [...read(sessionId), ...files.map((file) => ({ id: createUuid(), file }))]);
    },
    replace(id: string, file: File) {
      // Allocate a fresh id so a previous upload or receipt cannot overwrite the edit.
      write(sessionId, read(sessionId).map((entry) => entry.id === id ? { id: createUuid(), file } : entry));
    },
    remove(id: string) { write(sessionId, read(sessionId).filter((entry) => entry.id !== id)); },
    clear(ids: string[], generatedKey?: string) {
      write(sessionId, read(sessionId).filter((entry) => !ids.includes(entry.id) && (!generatedKey || entry.draftKey !== generatedKey)));
    },
    async upload(signal: AbortSignal, generated?: { key: string; file: File }): Promise<ChatAttachment[]> {
      const existing = read(sessionId);
      const submission = existing.filter((entry) => !entry.draftKey);
      if (generated) {
        // A failed send keeps the same asset path and terminal request ID on retry, even after reload.
        submission.push(existing.find((entry) => entry.draftKey === generated.key)
          ?? { id: createUuid(), file: generated.file, draftKey: generated.key });
      }
      const ids = submission.map((entry) => entry.id);
      const active = uploads.get(sessionId);
      if (active) {
        if (active.ids.length === ids.length && active.ids.every((id, index) => id === ids[index])) return active.promise;
        throw new Error('Another attachment upload is in progress. Try sending again once it finishes.');
      }
      if (existing.some((entry) => entry.draftKey) || generated) write(sessionId, submission);
      const unuploaded = submission.filter((entry) => !entry.uploaded && entry.file);
      if (!unuploaded.length) return submission.map((entry) => entry.uploaded!);
      const operation = uploadChatAttachments(unuploaded.map((entry) => entry.file!), { signal }).then((result) => {
        const uploaded = new Map(unuploaded.map((entry, index) => [entry.id, result[index]]));
        // Preserve Files for previews until delivery; retries use stored paths.
        write(sessionId, read(sessionId).map((entry) => uploaded.has(entry.id) ? { ...entry, uploaded: uploaded.get(entry.id) } : entry));
        return submission.map((entry) => entry.uploaded ?? uploaded.get(entry.id)!);
      });
      uploads.set(sessionId, { ids, promise: operation });
      try { return await operation; }
      finally { if (uploads.get(sessionId)?.promise === operation) uploads.delete(sessionId); }
    },
  };
}
