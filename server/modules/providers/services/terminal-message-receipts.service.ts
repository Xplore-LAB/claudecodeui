import { createHash } from 'node:crypto';

import { appConfigDb } from '@/modules/database/index.js';
import { sendAgentTerminalMessage } from '@/modules/websocket/index.js';
import type { TerminalSubmission } from '@/shared/types.js';
import { AppError, normalizeTerminalMessage, readObjectRecord } from '@/shared/utils.js';

type DeliveryReceipt = { digest: string; status: 'dispatching' | 'delivered' | 'rejected'; submittedAt: number };
const inFlight = new Map<string, Promise<{ submittedAt: number }>>();

function uncertain(): AppError {
  return new AppError('Delivery could not be confirmed. Check the existing conversation; this request will not be replayed.', {
    code: 'TERMINAL_DELIVERY_UNCONFIRMED', statusCode: 409,
  });
}

/** Used by sessionsService to bind retries durably before terminal I/O. An unfinished intent after a restart is uncertainty, never permission to replay. The injected transport is used by isolated receipt tests. */
export async function deliverTerminalMessageOnce(input: TerminalSubmission, deliver = sendAgentTerminalMessage): Promise<{ submittedAt: number }> {
  const message = normalizeTerminalMessage(input.message, input.requestId);
  const key = `terminal-message:${input.sessionId}:${input.requestId}`;
  const digest = createHash('sha256').update(message).digest('hex');
  const stored = appConfigDb.get(key);
  if (stored !== null) {
    let receipt: DeliveryReceipt;
    try { receipt = JSON.parse(stored) as DeliveryReceipt; } catch { throw uncertain(); }
    if (!receipt || !Number.isFinite(receipt.submittedAt) || typeof receipt.digest !== 'string') throw uncertain();
    if (receipt.digest !== digest) throw new AppError('Request id already used for another message.', { code: 'TERMINAL_REQUEST_CONFLICT', statusCode: 409 });
    if (receipt.status === 'delivered') return { submittedAt: receipt.submittedAt };
    if (receipt.status !== 'rejected') {
      const pending = inFlight.get(key);
      if (pending) return pending;
      throw uncertain();
    }
  }

  const submittedAt = Date.now();
  const receipt: DeliveryReceipt = { digest, status: 'dispatching', submittedAt };
  // A synchronous durable write precedes the first possible side effect.
  // Do not store prompt text or treat a lost acknowledgement as a failed send.
  appConfigDb.set(key, JSON.stringify(receipt));
  const operation = (async () => {
    try {
      await deliver({ ...input, message });
      appConfigDb.set(key, JSON.stringify({ ...receipt, status: 'delivered' }));
      return { submittedAt };
    } catch (error) {
      // Only an explicit pre-paste rejection is safe to retry. A crash or
      // transport error after paste remains indeterminate across restarts.
      if (error instanceof AppError && readObjectRecord(error.details)?.delivery === 'not-started') {
        appConfigDb.set(key, JSON.stringify({ ...receipt, status: 'rejected' }));
        throw error;
      }
      throw uncertain();
    }
  })();
  inFlight.set(key, operation);
  try { return await operation; }
  finally { if (inFlight.get(key) === operation) inFlight.delete(key); }
}
