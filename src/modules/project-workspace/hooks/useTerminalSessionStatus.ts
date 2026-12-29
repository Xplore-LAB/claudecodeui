import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';

/** Used by WorkspaceMain to route terminal-owned conversations back to their existing process. */
export function useTerminalSessionStatus(sessionId: string | null, viewingChat = true) {
  // Retain the last confirmed owner, tagged with its session to prevent stale responses crossing selections.
  const [status, setStatus] = useState<{ sessionId: string; active: boolean; nativeSessionReady: boolean } | null>(null);
  // A bootstrap acknowledgement triggers an immediate owner check instead of waiting for polling.
  const [refreshVersion, setRefreshVersion] = useState(0);
  const refresh = useCallback(() => setRefreshVersion((value) => value + 1), []);
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    let checking = false;
    let opening = viewingChat;
    const check = async () => {
      if (checking) return;
      checking = true;
      try {
        const response = await api.sessionDetails(sessionId);
        if (!response.ok) return;
        const body = await response.json();
        if (disposed) return;
        const sleeping = body?.data?.terminalSleeping === true;
        // Keep a sleeping conversation on the native transport, even when
        // resume needs attention. Never fall back to a competing SDK turn.
        setStatus({ sessionId, active: sleeping || body?.data?.terminalActive === true,
          nativeSessionReady: body?.data?.nativeSessionReady === true });
        if (opening && document.visibilityState !== 'hidden') {
          opening = false;
          if (sleeping && !body?.data?.terminalActive) {
            const result = await api.terminalPower(body.data.sessionId || sessionId, 'wake');
            if (!disposed && result.ok) window.dispatchEvent(new Event('cloudcli:codex-terminal-reconnected'));
          }
        }
      } catch {
        // The backend still enforces ownership if a temporary network error hides status.
      } finally {
        checking = false;
      }
    };
    const visible = () => { if (document.visibilityState !== 'hidden') void check(); };
    document.addEventListener('visibilitychange', visible);
    visible();
    const timer = window.setInterval(visible, 5000);
    return () => { disposed = true; document.removeEventListener('visibilitychange', visible); window.clearInterval(timer); };
  }, [sessionId, refreshVersion, viewingChat]);
  return {
    refresh,
    terminalOwned: status?.sessionId === sessionId && status.active,
    nativeSessionReady: status?.sessionId === sessionId ? status.nativeSessionReady : null,
  };
}
