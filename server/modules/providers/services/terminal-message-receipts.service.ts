import { createHash } from 'node:crypto';

import { appConfigDb } from '@/modules/database/index.js';
import { sendAgentTerminalMessage } from '@/modules/websocket/index.js';
import type { TerminalSubmission } from '@/shared/types.js';
import { AppError, normalizeTerminalMessage, readObjectRecord } from '@/shared/utils.js';

type Acknowledgement = { submittedAt: number; queued?: true };
type DeliveryReceipt = Acknowledgement & { digest: string; status: 'dispatching' | 'delivered' | 'rejected' };
const inFlight = new Map<string, Promise<Acknowledgement>>();

function uncertain(): AppError {
  return new AppError('Delivery could not be confirmed. Check the existing conversation; this request will not be replayed.', {
    code: 'TERMINAL_DELIVERY_UNCONFIRMED', statusCode: 409,
  });
}

/** Used by sessionsService to bind retries durably before terminal I/O. An unfinished intent after a restart is uncertainty, never permission to replay. The injected transport is used by isolated receipt tests. */
export async function deliverTerminalMessageOnce(input: TerminalSubmission, deliver = sendAgentTerminalMessage): Promise<Acknowledgement> {
  const message = normalizeTerminalMessage(input.message, input.requestId);
  const key = `terminal-message:${input.sessionId}:${input.requestId}`;
  const digest = createHash('sha256').update(message).digest('hex');
  const stored = appConfigDb.get(key);
  if (stored !== null) {
    let receipt: DeliveryReceipt;
    try { receipt = JSON.parse(stored) as DeliveryReceipt; } catch { throw uncertain(); }
    if (!receipt || !Number.isFinite(receipt.submittedAt) || typeof receipt.digest !== 'string') throw uncertain();
    if (receipt.digest !== digest) throw new AppError('Request id already used for another message.', { code: 'TERMINAL_REQUEST_CONFLICT', statusCode: 409 });
    if (receipt.status === 'delivered') return { submittedAt: receipt.submittedAt, ...(receipt.queued ? { queued: true } : {}) };
    if (receipt.status !== 'rejected') {
      const pending = inFlight.get(key);
      if (pending) return pending;
      throw uncertain();
    }
  }

  const submittedAt = Date.now();
  // A retry after the turn ends must return the original queue receipt even if
  // the browser now shows the ordinary Send button.
  const ack: Acknowledgement = { submittedAt, ...(input.followUp === 'queue' ? { queued: true } : {}) };
  const receipt: DeliveryReceipt = { digest, status: 'dispatching', ...ack };
  // A synchronous durable write precedes the first possible side effect.
  // Do not store prompt text or treat a lost acknowledgement as a failed send.
  appConfigDb.set(key, JSON.stringify(receipt));
  const operation = (async () => {
    try {
      await deliver({ ...input, message });
      appConfigDb.set(key, JSON.stringify({ ...receipt, status: 'delivered' }));
      return ack;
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
