import { useEffect, useRef } from 'react';

import { useTheme } from '@/shared/context/ThemeContext';
import type { Project, ProjectSession } from '@/shared/types';
import { getShellWebSocketUrl, parseShellMessage, sendSocketMessage } from '@/modules/shell/utils/socket';

type AgentTerminalBootstrapProps = {
  project: Project;
  session: ProjectSession;
  onReady: () => void;
  onError: (message: string) => void;
};

/** Used by project-workspace to start a retained CLI behind the visible chat without mounting xterm. */
export function AgentTerminalBootstrap({ project, session, onReady, onError }: AgentTerminalBootstrapProps) {
  const { isDarkMode } = useTheme();
  const callbacksRef = useRef({ onReady, onError, isDarkMode });
  useEffect(() => { callbacksRef.current = { onReady, onError, isDarkMode }; }, [onReady, onError, isDarkMode]);
  const projectPath = project.fullPath || project.path || '';
  const sessionId = session.id;
  const provider = session.__provider || session.provider || 'codex';

  useEffect(() => {
    let disposed = false;
    let completed = false;
    let attempt = 0;
    let socket: WebSocket | null = null;
    let timer: number | undefined;
    const connect = () => {
      const url = getShellWebSocketUrl();
      if (!url) {
        callbacksRef.current.onError('Authentication required');
        return;
      }
      const connection = new WebSocket(url);
      socket = connection;
      connection.onopen = () => {
        if (disposed || socket !== connection) return;
        sendSocketMessage(connection, { type: 'init', projectPath, sessionId, provider,
          hasSession: true, persistent: true, forceRestart: false, cols: 80, rows: 24,
          initialCommand: null, isPlainShell: false,
          colorScheme: callbacksRef.current.isDarkMode ? 'dark' : 'light' });
      };
      connection.onmessage = (event) => {
        if (disposed || completed || socket !== connection) return;
        const message = parseShellMessage(String(event.data));
        if (message?.type === 'terminal_session') {
          completed = true;
          callbacksRef.current.onReady();
          connection.close();
        } else if (message?.type === 'error') {
          completed = true;
          callbacksRef.current.onError(String(message.message || 'Could not start session'));
          connection.close();
        }
      };
      connection.onclose = () => {
        if (disposed || completed || socket !== connection) return;
        timer = window.setTimeout(connect, Math.min(1000 * 2 ** Math.min(attempt++, 4), 15000));
      };
      connection.onerror = () => connection.close();
    };
    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, [projectPath, provider, sessionId]);

  return null;
}
