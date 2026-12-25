import { createUuid } from '@/shared/utils';

type TerminalRequest = { id: string; fingerprint: string };

// This non-security fingerprint avoids storing another copy of prompt text.
// The backend binds the real body with SHA-256 and rejects mismatched retries.
export function terminalDraftFingerprint(message: string): string {
  let hash = 14695981039346656037n;
  for (let index = 0; index < message.length; index++) hash = BigInt.asUintN(64, (hash ^ BigInt(message.charCodeAt(index))) * 1099511628211n);
  return `${message.length}:${hash.toString(16)}`;
}

/** Used by useTerminalChatComposer to preserve retry identity across remounts and reloads, without automatically resending. */
export function terminalSubmissionRequest(sessionId: string, message: string): TerminalRequest {
  const key = `terminal-request:${sessionId}`;
  const digest = terminalDraftFingerprint(message.replace(/\r\n/g, '\n').trim());
  try {
    const existing = JSON.parse(sessionStorage.getItem(key) || 'null') as TerminalRequest | null;
    if (existing?.fingerprint === digest && /^[a-zA-Z0-9-]{1,80}$/.test(existing.id)) return existing;
  } catch { /* Storage can be unavailable; the composer also retains its in-memory request. */ }
  const request = { id: createUuid(), fingerprint: digest };
  try { sessionStorage.setItem(key, JSON.stringify(request)); } catch { /* The current mounted composer still retries safely. */ }
  return request;
}

/** Used by useTerminalChatComposer after a positive delivery acknowledgement; never clear a newer request. */
export function clearTerminalSubmissionRequest(sessionId: string, requestId: string): void {
  const key = `terminal-request:${sessionId}`;
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) || 'null') as TerminalRequest | null;
    if (stored?.id === requestId) sessionStorage.removeItem(key);
  } catch { /* No effect on acknowledged delivery. */ }
}
