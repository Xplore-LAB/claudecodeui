import { useCallback, useEffect, useRef, useState } from 'react';

import { api, readApiJson } from '@/shared/api';
import { useWebSocket } from '@/shared/context/WebSocketContext';
import type { TerminalActivity } from '@/shared/types';

const UNKNOWN_ACTIVITY: TerminalActivity = { state: 'unknown', startedAt: null, updatedAt: null, submittedAt: null };
const VALID_STATES = new Set(['unknown', 'awaiting', 'unconfirmed', 'running', 'action_required', 'completed', 'interrupted', 'failed', 'stopped']);

/** Shared by the poll and the composer's explicit check when a tap races the end of a turn. */
export async function fetchTerminalActivity(sessionId: string, signal: AbortSignal): Promise<TerminalActivity> {
  const response = await api.terminalActivity(sessionId, { signal });
  const { data } = await readApiJson<{ data: TerminalActivity }>(response);
  if (!data || !VALID_STATES.has(data.state)) throw new Error('Invalid activity status');
  return data;
}

/** Used by useTerminalChatComposer to restore CLI turn status across page loads, backgrounding and session changes. */
export function useTerminalActivity(sessionId: string, enabled: boolean, onSettled: () => void) {
  const { subscribe } = useWebSocket();
  // Tag replies so a delayed request from another conversation cannot leak its status.
  const [snapshot, setSnapshot] = useState<{ sessionId: string; activity: TerminalActivity } | null>(null);
  // Bridge a confirmed send until the corresponding new CLI event is observable.
  const [submission, setSubmission] = useState<{ sessionId: string; at: number } | null>(null);
  const refreshRef = useRef<(() => void) | null>(null);
  const submissionGeneration = useRef(0);
  const settledRef = useRef(onSettled);
  useEffect(() => { settledRef.current = onSettled; }, [onSettled]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let inFlight = false;
    let trailing = false;
    let previous: TerminalActivity | null = null;
    let controller: AbortController | null = null;
    const isForeground = () => document.visibilityState !== 'hidden';
    const check = async () => {
      if (disposed || !isForeground()) return;
      if (!navigator.onLine) {
        setSnapshot({ sessionId, activity: { ...UNKNOWN_ACTIVITY, state: 'offline' } });
        return;
      }
      if (inFlight) { trailing = true; return; }
      inFlight = true;
      try {
        do {
          trailing = false;
          const generation = submissionGeneration.current;
          controller = new AbortController();
          const timeout = window.setTimeout(() => controller?.abort(), 8000);
          try {
            const data = await fetchTerminalActivity(sessionId, controller.signal);
            if (disposed) return;
            setSnapshot({ sessionId, activity: { ...data, clockOffsetMs: typeof data.serverTime === 'number' ? data.serverTime - Date.now() : 0 } });
            // A query begun before a send cannot acknowledge that send. The
            // fresh query uses the server's submission clock, not the phone's.
            if (generation === submissionGeneration.current) setSubmission(null);
            if (['completed', 'interrupted', 'failed'].includes(data.state) && previous
              && (previous.state === 'running' || previous.state === 'awaiting'
                || (data.updatedAt !== null && data.updatedAt > (previous.updatedAt ?? 0)))) {
              settledRef.current();
            }
            previous = data;
          } catch {
            if (!disposed) setSnapshot({ sessionId, activity: { ...UNKNOWN_ACTIVITY, state: 'offline' } });
          } finally { window.clearTimeout(timeout); }
        } while (trailing && !disposed && isForeground() && navigator.onLine);
      } finally { inFlight = false; }
    };
    const recover = () => { void check(); };
    refreshRef.current = recover;
    const unsubscribe = subscribe((event) => {
      if (event.kind === 'websocket_reconnected' || (event.kind === 'session_upserted' && event.sessionId === sessionId)) recover();
    });
    const offline = () => { controller?.abort(); setSnapshot({ sessionId, activity: { ...UNKNOWN_ACTIVITY, state: 'offline' } }); };
    let idleTick = false;
    const timer = window.setInterval(() => {
      idleTick = !idleTick;
      if (previous?.state === 'running' || idleTick) recover();
    }, 1000);
    document.addEventListener('visibilitychange', recover);
    window.addEventListener('focus', recover);
    window.addEventListener('online', recover);
    window.addEventListener('offline', offline);
    recover();
    return () => {
      disposed = true;
      controller?.abort();
      refreshRef.current = null;
      unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', recover);
      window.removeEventListener('focus', recover);
      window.removeEventListener('online', recover);
      window.removeEventListener('offline', offline);
    };
  }, [enabled, sessionId, subscribe]);

  const markSubmitted = useCallback(() => {
    submissionGeneration.current += 1;
    setSubmission({ sessionId, at: Date.now() });
    setSnapshot((previous) => previous?.sessionId === sessionId && previous.activity.state === 'offline' ? null : previous);
    refreshRef.current?.();
  }, [sessionId]);

  let activity = snapshot?.sessionId === sessionId ? snapshot.activity : UNKNOWN_ACTIVITY;
  const submittedAt = submission?.sessionId === sessionId ? submission.at : null;
  if (submittedAt !== null && activity.state !== 'offline' && activity.state !== 'stopped'
    && activity.state !== 'running') {
    activity = { ...activity, state: 'awaiting', startedAt: submittedAt, serverTime: submittedAt, clockOffsetMs: 0 };
  }
  return { activity, markSubmitted, refresh: () => refreshRef.current?.() };
}
