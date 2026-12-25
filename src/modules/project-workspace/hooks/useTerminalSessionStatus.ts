import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';

/** Used by WorkspaceMain to route terminal-owned conversations back to their existing process. */
export function useTerminalSessionStatus(sessionId: string | null) {
  // Retain the last confirmed owner, tagged with its session to prevent stale responses crossing selections.
  const [status, setStatus] = useState<{ sessionId: string; active: boolean; nativeSessionReady: boolean } | null>(null);
  // A bootstrap acknowledgement triggers an immediate owner check instead of waiting for polling.
  const [refreshVersion, setRefreshVersion] = useState(0);
  const refresh = useCallback(() => setRefreshVersion((value) => value + 1), []);
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const response = await api.sessionDetails(sessionId);
        if (!response.ok) return;
        const body = await response.json();
        if (!disposed) setStatus({ sessionId, active: body?.data?.terminalActive === true,
          nativeSessionReady: body?.data?.nativeSessionReady === true });
      } catch {
        // The backend still enforces ownership if a temporary network error hides status.
      } finally {
        checking = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [sessionId, refreshVersion]);
  return {
    refresh,
    terminalOwned: status?.sessionId === sessionId && status.active,
    nativeSessionReady: status?.sessionId === sessionId ? status.nativeSessionReady : null,
  };
}
