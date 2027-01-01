import { useCallback, useEffect } from 'react';

import { usePaletteOpsRegister } from '@/modules/command-palette';
import { reportAndroidRecentSession } from '@/shared/api';
import { writeSelectedProvider } from '@/shared/selectedProvider';
import { getSessionTitle } from '@/shared/utils';
import { useProjectEffectsState, useProjectMainState } from '@/modules/project-workspace/context/ProjectsStateContext';
import type { LLMProvider, ProjectWorkspaceShellProps } from '@/shared/types';

/** Headless controller rendered by ProjectWorkspaceShell to register palette operations and handle service-worker navigation messages. */
export default function ProjectEffects({
  navigate,
}: Pick<ProjectWorkspaceShellProps, 'navigate'>) {
  const {
    openSettings,
    refreshProjectsSilently,
    setActiveTab,
    setSidebarOpen,
  } = useProjectEffectsState();
  const { selectedProject, selectedSession } = useProjectMainState();
  const recentSessionId = selectedSession?.isArchived ? null : selectedSession?.id;
  const recentSessionTitle = selectedSession ? getSessionTitle(selectedSession) : '';

  useEffect(() => {
    if (recentSessionId && recentSessionTitle) reportAndroidRecentSession(recentSessionTitle);
  }, [recentSessionId, recentSessionTitle]);

  const openPlugin = useCallback((name: string) => {
    if (!selectedProject) return false;
    setActiveTab(`plugin:${name}`);
    setSidebarOpen(false);
    return true;
  }, [selectedProject, setActiveTab, setSidebarOpen]);

  usePaletteOpsRegister({
    openPlugin,
    openSettings,
    refreshProjects: refreshProjectsSilently,
  });

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return undefined;
    }

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      const message = event.data;
      if (!message || message.type !== 'notification:navigate') {
        return;
      }

      if (typeof message.provider === 'string' && message.provider.trim()) {
        writeSelectedProvider(message.provider as LLMProvider);
      }

      setActiveTab('chat');
      setSidebarOpen(false);
      void refreshProjectsSilently();

      if (typeof message.sessionId === 'string' && message.sessionId) {
        navigate(`/session/${message.sessionId}`);
        return;
      }

      navigate('/');
    };

    navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);

    return () => {
      navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
    };
  }, [navigate, refreshProjectsSilently, setActiveTab, setSidebarOpen]);

  return null;
}
