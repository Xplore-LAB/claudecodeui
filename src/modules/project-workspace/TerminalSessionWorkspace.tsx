import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AgentTerminalBootstrap } from '@/modules/shell';
import { StandaloneShell } from '@/modules/standalone-shell';
import { api } from '@/shared/api';
import { writeSelectedProvider } from '@/shared/selectedProvider';
import type { LLMProvider, Project, ProjectSession, SessionEstablishedContext } from '@/shared/types';

type TerminalSessionWorkspaceProps = {
  project: Project;
  session: ProjectSession | null;
  isActive: boolean;
  onSessionEstablished: (id: string, context: SessionEstablishedContext) => void;
  onNavigateToSession: (id: string) => void;
  /** Starts Codex behind the chat while the terminal tab remains an explicit choice. */
  autoStartProvider?: 'codex';
  background?: boolean;
  reconnectVersion?: number;
  onReady?: () => void;
};

/** Used by WorkspaceMain for its terminal tab and to bootstrap a native conversation behind chat. */
export default function TerminalSessionWorkspace({
  project, session, isActive, onSessionEstablished, onNavigateToSession, autoStartProvider, background = false, reconnectVersion = 0, onReady,
}: TerminalSessionWorkspaceProps) {
  const { t } = useTranslation();
  // Disable duplicate creation while the server allocates the shared terminal id.
  const [starting, setStarting] = useState(false);
  // Surface allocation failures before a terminal connection can exist.
  const [error, setError] = useState('');
  // Remount only the bootstrap transport when the user retries a failed launch.
  const [retry, setRetry] = useState(0);
  const creating = useRef(false);
  const autoStartRequested = useRef(false);

  const start = useCallback(async (provider: LLMProvider) => {
    if (creating.current) return;
    creating.current = true;
    setStarting(true);
    setError('');
    try {
      const response = await api.providers.createSession({ provider, projectPath: project.fullPath || project.path || '' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.json();
      const id = body?.data?.sessionId;
      if (!id) throw new Error(t('terminalSession.createFailed'));
      writeSelectedProvider(provider);
      onSessionEstablished(id, { project, provider, summary: body.data.sessionName });
      onNavigateToSession(id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      creating.current = false;
      setStarting(false);
    }
  }, [onNavigateToSession, onSessionEstablished, project, t]);

  useEffect(() => {
    if (session || !isActive || !autoStartProvider || autoStartRequested.current) return;
    // React StrictMode and parent rerenders must not allocate another session.
    // A failed allocation stays visible and can be retried explicitly.
    autoStartRequested.current = true;
    void start(autoStartProvider);
  }, [autoStartProvider, isActive, session, start]);

  if (background) {
    return <div className="shrink-0 px-4 py-2 text-sm text-muted-foreground">
      {session && isActive && !error && <AgentTerminalBootstrap key={retry} project={project} session={session}
        onReady={() => onReady?.()} onError={setError} />}
      {error ? <p role="alert">{t('terminalSession.createFailed')}: {error}{' '}
        <button type="button" className="underline" disabled={starting} onClick={() => {
          setError('');
          if (session) setRetry((value) => value + 1);
          else void start('codex');
        }}>{t('terminalSession.retry')}</button>
      </p> : <p role="status">{t('terminalSession.initializing')}</p>}
    </div>;
  }

  if (session) {
    return <Suspense fallback={null}><StandaloneShell key={`${project.projectId}:${session.id}:${reconnectVersion}`} project={project} session={session}
      persistent autoConnect={isActive} isActive={isActive} showHeader={false} /></Suspense>;
  }

  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 p-6 text-center">
      <h2 className="text-lg font-semibold">{t('terminalSession.title')}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{t('terminalSession.description')}</p>
      <div className="flex flex-wrap justify-center gap-3">
        {(['codex', 'claude'] as const).map((provider) => (
          <button key={provider} type="button" disabled={starting} onClick={() => void start(provider)}
            className="rounded-md border border-border bg-card px-4 py-2 text-sm disabled:opacity-50">
            {starting ? t('terminalSession.starting') : provider === 'codex' ? 'Codex' : 'Claude Code'}
          </button>
        ))}
      </div>
      {error && <p role="alert" className="text-sm text-red-500">{t('terminalSession.createFailed')}: {error}</p>}
    </div>
  );
}
