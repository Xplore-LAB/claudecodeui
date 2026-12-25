import { useEffect, useRef } from 'react';

type TerminalTranscriptSyncArgs = {
  enabled: boolean;
  sessionId: string | null;
  refresh: () => Promise<void>;
};

// File notifications provide low latency; this catches missed notifications
// without repeatedly fetching history from hidden tabs or background phones.
const TERMINAL_TRANSCRIPT_RECOVERY_MS = 10_000;

/** Used by useChatSessionState to recover persisted history on chat activation and return from background. */
export function useTerminalTranscriptSync({ enabled, sessionId, refresh }: TerminalTranscriptSyncArgs): void {
  const refreshRef = useRef(refresh);
  useEffect(() => { refreshRef.current = refresh; }, [refresh]);

  useEffect(() => {
    if (!enabled || !sessionId) return;
    let disposed = false;
    let inFlight = false;
    const recover = async () => {
      if (disposed || inFlight || document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        await refreshRef.current();
      } catch {
        // Retain the current transcript on temporary network failure; retry
        // on the next notification, recovery tick, or foreground transition.
      } finally {
        inFlight = false;
      }
    };
    const onReturn = () => { void recover(); };
    void recover();
    const timer = window.setInterval(onReturn, TERMINAL_TRANSCRIPT_RECOVERY_MS);
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    window.addEventListener('online', onReturn);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onReturn);
    };
  }, [enabled, sessionId]);
}
