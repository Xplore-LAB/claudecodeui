import { useCallback, useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';

import type { Project, ProjectSession, WorkspaceTerminalAgent } from '@/shared/types';
import { TERMINAL_INIT_DELAY_MS } from '@/shared/constants';
import { getShellWebSocketUrl, parseShellMessage, sendSocketMessage } from '@/modules/shell/utils/socket';
import { readSelectedProvider } from '@/shared/selectedProvider';

const ANSI_ESCAPE_REGEX =
  /(?:\u001B\[[0-?]*[ -/]*[@-~]|\u009B[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\u009D[^\u0007\u009C]*(?:\u0007|\u009C)|\u001B[PX^_][^\u001B]*\u001B\\|[\u0090\u0098\u009E\u009F][^\u009C]*\u009C|\u001B[@-Z\\-_])/g;
const PROCESS_EXIT_REGEX = /Process exited with code (\d+)/;
const SHELL_HANDSHAKE_TIMEOUT_MS = 15000;

type UseShellConnectionOptions = {
  wsRef: MutableRefObject<WebSocket | null>;
  terminalRef: MutableRefObject<Terminal | null>;
  fitAddonRef: MutableRefObject<FitAddon | null>;
  selectedProjectRef: MutableRefObject<Project | null | undefined>;
  selectedSessionRef: MutableRefObject<ProjectSession | null | undefined>;
  initialCommandRef: MutableRefObject<string | null | undefined>;
  isPlainShellRef: MutableRefObject<boolean>;
  bypassPermissionsRef: MutableRefObject<boolean>;
  isDarkModeRef: MutableRefObject<boolean>;
  onProcessCompleteRef: MutableRefObject<((exitCode: number) => void) | null | undefined>;
  isInitialized: boolean;
  autoConnect: boolean;
  persistent?: boolean;
  workspaceAgent?: WorkspaceTerminalAgent;
  closeSocket: () => void;
  clearTerminalScreen: () => void;
  onOutputRef?: MutableRefObject<(() => void) | null>;
};

type UseShellConnectionResult = {
  isConnected: boolean;
  isConnecting: boolean;
  claudeLaunchColorScheme: 'light' | 'dark' | null;
  attachCommand: string | null;
  closeSocket: () => void;
  connectToShell: (options?: { forceRestart?: boolean }) => void;
  disconnectFromShell: (options?: { suppressAutoConnect?: boolean }) => void;
};

/** Used by the shell runtime to attach and recover the terminal transport. */
export function useShellConnection({
  wsRef,
  terminalRef,
  fitAddonRef,
  selectedProjectRef,
  selectedSessionRef,
  initialCommandRef,
  isPlainShellRef,
  bypassPermissionsRef,
  isDarkModeRef,
  onProcessCompleteRef,
  isInitialized,
  autoConnect,
  persistent = false,
  workspaceAgent,
  closeSocket,
  clearTerminalScreen,
  onOutputRef,
}: UseShellConnectionOptions): UseShellConnectionResult {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  // The theme the server says the Claude CLI in this pty was launched for. Only
  // the server knows it: a reconnect can reattach to a CLI started in another
  // theme. Null when the pty runs anything else or no socket is open.
  const [claudeLaunchColorScheme, setClaudeLaunchColorScheme] = useState<'light' | 'dark' | null>(null);
  // The server supplies the command that attaches a local terminal to this same process.
  const [attachCommand, setAttachCommand] = useState<string | null>(null);
  // Only a replaced/expired stream needs a full replay; transient disconnects retain the screen.
  const awaitingReplayRef = useRef(persistent);
  const outputCursorRef = useRef<{ key: string; terminal: Terminal; streamId: string; seq: number } | null>(null);
  // Schedule another attempt even when a synchronous failure batches both connecting updates.
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const handshakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectingRef = useRef(false);
  const forceRestartOnInitRef = useRef(false);
  const suppressAutoConnectRef = useRef(false);
  const mountedRef = useRef(false);

  const clearConnectionTimers = useCallback(() => {
    if (handshakeTimerRef.current !== null) clearTimeout(handshakeTimerRef.current);
    if (initTimerRef.current !== null) clearTimeout(initTimerRef.current);
    handshakeTimerRef.current = null;
    initTimerRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearConnectionTimers();
      // useShellRuntime/useShellTerminal own socket disposal; this hook owns its timers.
    };
  }, [clearConnectionTimers]);

  const handleProcessCompletion = useCallback(
    (output: string) => {
      if (!isPlainShellRef.current || !onProcessCompleteRef.current) {
        return;
      }

      const sanitizedOutput = output.replace(ANSI_ESCAPE_REGEX, '');
      const cleanOutput = sanitizedOutput;
      if (cleanOutput.includes('Process exited with code 0')) {
        onProcessCompleteRef.current(0);
        return;
      }

      const match = cleanOutput.match(PROCESS_EXIT_REGEX);
      if (!match) {
        return;
      }

      const exitCode = Number.parseInt(match[1], 10);
      if (!Number.isNaN(exitCode) && exitCode !== 0) {
        onProcessCompleteRef.current(exitCode);
      }
    },
    [isPlainShellRef, onProcessCompleteRef],
  );

  const handleSocketMessage = useCallback(
    (rawPayload: string) => {
      const message = parseShellMessage(rawPayload);
      if (!message) {
        console.error('[Shell] Error handling WebSocket message:', rawPayload);
        return;
      }

      if (message.type === 'terminal_replay') {
        awaitingReplayRef.current = message.reset !== false;
        if (message.reset !== false) outputCursorRef.current = null;
        return;
      }

      if (message.type === 'output') {
        const output = typeof message.data === 'string' ? message.data : '';
        const cursor = outputCursorRef.current;
        if (cursor && message.streamId === cursor.streamId && typeof message.seq === 'number' && message.seq <= cursor.seq) return;
        if (output && awaitingReplayRef.current) {
          clearTerminalScreen();
          awaitingReplayRef.current = false;
        }
        handleProcessCompletion(output);
        terminalRef.current?.write(output);
        const terminal = terminalRef.current;
        if (terminal && typeof message.streamId === 'string' && typeof message.seq === 'number') {
          // xterm retains queued writes across reconnects, so advance when it accepts the data.
          outputCursorRef.current = { key: JSON.stringify([selectedProjectRef.current?.fullPath || selectedProjectRef.current?.path,
            selectedSessionRef.current?.id, isPlainShellRef.current]), terminal, streamId: message.streamId, seq: message.seq };
        }
        setReconnectAttempt(0);
        onOutputRef?.current?.();
        return;
      }

      if (message.type === 'error') {
        // The server sends this instead of spawning a PTY, then keeps the
        // socket open — so without writing it out the terminal just stays
        // blank forever under a green "connected" dot. Deliberately not
        // closing the socket: `onclose` clears the screen and would erase
        // the very message being surfaced here.
        const detail = typeof message.message === 'string' && message.message
          ? message.message
          : 'Shell error';
        terminalRef.current?.write(`\r\n\x1b[31m${detail}\x1b[0m\r\n`);
        return;
      }

      if (message.type === 'terminal_session') {
        setAttachCommand(typeof message.attachCommand === 'string' ? message.attachCommand : null);
        return;
      }

      if (message.type === 'claude_theme') {
        const { colorScheme } = message;
        setClaudeLaunchColorScheme(colorScheme === 'light' || colorScheme === 'dark' ? colorScheme : null);
      }
    },
    [clearTerminalScreen, handleProcessCompletion, isPlainShellRef, onOutputRef, selectedProjectRef, selectedSessionRef, terminalRef],
  );

  const connectWebSocket = useCallback(
    (isConnectionLocked = false) => {
      if (!mountedRef.current || wsRef.current || (connectingRef.current && !isConnectionLocked) || isConnecting || isConnected) {
        return;
      }

      try {
        const wsUrl = getShellWebSocketUrl();
        if (!wsUrl) {
          connectingRef.current = false;
          setIsConnecting(false);
          return;
        }

        connectingRef.current = true;
        awaitingReplayRef.current = persistent;

        const socket = new WebSocket(wsUrl);
        wsRef.current = socket;

        const releaseSocket = () => {
          if (!mountedRef.current || wsRef.current !== socket) return;
          clearConnectionTimers();
          socket.onopen = null;
          socket.onmessage = null;
          socket.onclose = null;
          socket.onerror = null;
          wsRef.current = null;
          setIsConnected(false);
          setIsConnecting(false);
          setClaudeLaunchColorScheme(null);
          setAttachCommand(null);
          connectingRef.current = false;
          setReconnectAttempt((attempt) => attempt + 1);
          // Only the transport closes; persistent CLI processes and visible output survive.
          if (!persistent) clearTerminalScreen();
          socket.close();
        };
        handshakeTimerRef.current = setTimeout(releaseSocket, SHELL_HANDSHAKE_TIMEOUT_MS);

        socket.onopen = () => {
          if (!mountedRef.current || wsRef.current !== socket) return;
          clearConnectionTimers();
          setIsConnected(true);
          setIsConnecting(false);
          connectingRef.current = false;

          initTimerRef.current = setTimeout(() => {
            initTimerRef.current = null;
            if (wsRef.current !== socket || socket.readyState !== WebSocket.OPEN) return;
            const currentTerminal = terminalRef.current;
            const currentFitAddon = fitAddonRef.current;
            const currentProject = selectedProjectRef.current;
            if (!currentTerminal || !currentFitAddon || !currentProject) {
              return;
            }

            currentFitAddon.fit();
            const forceRestart = forceRestartOnInitRef.current;
            forceRestartOnInitRef.current = false;
            const cursor = outputCursorRef.current;
            const key = JSON.stringify([currentProject.fullPath || currentProject.path,
              selectedSessionRef.current?.id, isPlainShellRef.current]);
            const canResume = persistent && !forceRestart && cursor?.key === key && cursor.terminal === currentTerminal;
            if (!canResume) outputCursorRef.current = null;

            sendSocketMessage(socket, {
              type: 'init',
              projectPath: currentProject.fullPath || currentProject.path || '',
              sessionId: isPlainShellRef.current ? null : selectedSessionRef.current?.id || null,
              hasSession: isPlainShellRef.current ? false : Boolean(selectedSessionRef.current),
              provider: isPlainShellRef.current ? 'plain-shell' : (selectedSessionRef.current?.__provider ?? readSelectedProvider()),
              ...(workspaceAgent ? { workspaceAgent: workspaceAgent.id } : {}),
              cols: currentTerminal.cols,
              rows: currentTerminal.rows,
              initialCommand: initialCommandRef.current,
              isPlainShell: isPlainShellRef.current,
              forceRestart,
              persistent,
              ...(canResume ? { streamId: cursor.streamId, lastSeq: cursor.seq } : {}),
              // Launch-time flag: bypass mode can only join the CLI's
              // shift+tab cycle when claude starts with it.
              bypassPermissions: bypassPermissionsRef.current,
              // Launch-time too: a CLI picks its colours when it starts.
              colorScheme: isDarkModeRef.current ? 'dark' : 'light',
            });
          }, TERMINAL_INIT_DELAY_MS);
        };

        socket.onmessage = (event) => {
          if (!mountedRef.current || wsRef.current !== socket) return;
          const rawPayload = typeof event.data === 'string' ? event.data : String(event.data ?? '');
          handleSocketMessage(rawPayload);
        };

        socket.onclose = releaseSocket;
        socket.onerror = releaseSocket;
      } catch {
        clearConnectionTimers();
        setIsConnected(false);
        setIsConnecting(false);
        connectingRef.current = false;
        forceRestartOnInitRef.current = false;
        setReconnectAttempt((attempt) => attempt + 1);
      }
    },
    [
      bypassPermissionsRef,
      clearTerminalScreen,
      clearConnectionTimers,
      fitAddonRef,
      handleSocketMessage,
      initialCommandRef,
      persistent,
      isConnected,
      isConnecting,
      isDarkModeRef,
      isPlainShellRef,
      selectedProjectRef,
      selectedSessionRef,
      terminalRef,
      workspaceAgent,
      wsRef,
    ],
  );

  const connectToShell = useCallback((options?: { forceRestart?: boolean }) => {
    if (!isInitialized || isConnected || isConnecting || connectingRef.current || wsRef.current) {
      return;
    }

    forceRestartOnInitRef.current = Boolean(options?.forceRestart);
    suppressAutoConnectRef.current = false;
    connectingRef.current = true;
    setIsConnecting(true);
    connectWebSocket(true);
  }, [connectWebSocket, isConnected, isConnecting, isInitialized, wsRef]);

  const disconnectFromShell = useCallback((options?: { suppressAutoConnect?: boolean }) => {
    if (options?.suppressAutoConnect) {
      suppressAutoConnectRef.current = true;
    }

    clearConnectionTimers();
    closeSocket();
    if (!persistent) clearTerminalScreen();
    setAttachCommand(null);
    setIsConnected(false);
    setIsConnecting(false);
    setClaudeLaunchColorScheme(null);
    connectingRef.current = false;
    forceRestartOnInitRef.current = false;
  }, [clearConnectionTimers, clearTerminalScreen, closeSocket, persistent]);

  useEffect(() => {
    if (
      !autoConnect ||
      suppressAutoConnectRef.current ||
      !isInitialized ||
      isConnecting ||
      isConnected
    ) {
      return;
    }

    const delay = Math.min(1000 * 2 ** Math.min(reconnectAttempt, 4), 15000);
    const reconnectTimer = window.setTimeout(() => connectToShell(), delay);
    return () => window.clearTimeout(reconnectTimer);
  }, [autoConnect, connectToShell, isConnected, isConnecting, isInitialized, reconnectAttempt]);

  return {
    isConnected,
    isConnecting,
    claudeLaunchColorScheme,
    attachCommand,
    closeSocket,
    connectToShell,
    disconnectFromShell,
  };
}
