import type { PaperEvidenceNote } from '@/shared/types';
import { createUuid } from '@/shared/utils';

/** Used by the paper reader and Agent response card to access the shared evidence store. */
export function withNotes<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return withEvidenceStore('notes', mode, operation);
}

function withEvidenceStore<T>(name: string, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cloudcli-paper-evidence', 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id' }).createIndex('edition', 'edition');
      if (!db.objectStoreNames.contains('reviews')) db.createObjectStore('reviews', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('editions')) db.createObjectStore('editions', { keyPath: 'edition' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(name, mode);
      const result = operation(transaction.objectStore(name));
      transaction.oncomplete = () => { db.close(); resolve(result.result); };
      transaction.onabort = transaction.onerror = () => { db.close(); reject(transaction.error ?? result.error); };
    };
  });
}

const REQUEST_PREFIX = 'cloudcli-paper-agent:';

/** Tracks a reading request in this tab so an Agent response cannot choose its own source anchor. */
export function storePaperRequest(projectId: string, note: PaperEvidenceNote, path: string) {
  const id = createUuid();
  sessionStorage.setItem(REQUEST_PREFIX + id, JSON.stringify({ projectId, note, path }));
  return id;
}

/** Resolves the source evidence for a response to a recorded request in the current project. */
export function readPaperRequest(projectId: string, id: string): { note: PaperEvidenceNote; path: string } | null {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    const stored = JSON.parse(sessionStorage.getItem(REQUEST_PREFIX + id) ?? 'null');
    return stored?.projectId === projectId ? { note: stored.note, path: stored.path } : null;
  } catch {
    return null;
  }
}


/** Used by the review matrix controls to persist requests and extracted results. */
export function withReviews<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return withEvidenceStore('reviews', mode, operation);
}

/** Reads or writes a DOI or citation associated with one PDF edition. */
export function withEditions<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return withEvidenceStore('editions', mode, operation);
}
