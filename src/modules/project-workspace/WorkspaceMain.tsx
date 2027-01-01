import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, type Dispatch, type SetStateAction, useRef, useState } from 'react';

import { getSessionTitle } from '@/shared/utils';
import { ChatInterface } from '@/modules/chat';
import { PaperLibrary } from '@/modules/paper-library';
import { useUiPreferences } from '@/shared/context/UiPreferencesContext';
import { useSelectedProvider } from '@/shared/hooks/useSelectedProvider';
import { api, readApiJson } from '@/shared/api';
import { useBrowserUseEnabled } from '@/modules/browser-use';
import { usePaletteOpsRegister } from '@/modules/command-palette';
import { useTaskMasterProjectSync, useTasksSettings } from '@/modules/task-master';
import type { AppTab, DirectoryRevealRequest, PaperEvidence, Project, ProjectSession, SessionEstablishedContext, SessionNavigationOptions, SettingsMainTab, WorkspaceConversationAgent, WorkspaceTerminalAgent } from '@/shared/types';
import { useFileOpenResolver } from '@/modules/project-workspace/hooks/useFileOpenResolver';
import { useTerminalSessionStatus } from '@/modules/project-workspace/hooks/useTerminalSessionStatus';
import { useEditorSidebar } from '@/modules/code-editor';
import WorkspaceHeader from '@/modules/project-workspace/WorkspaceHeader';
import ShellOverlayDialog from '@/modules/project-workspace/ShellOverlayDialog';
import WorkspaceStateView from '@/modules/project-workspace/WorkspaceStateView';
import WorkspaceErrorBoundary from '@/modules/project-workspace/WorkspaceErrorBoundary';
import ProjectOverview from '@/modules/project-workspace/ProjectOverview';
import WorkspaceSwitcher from '@/modules/project-workspace/WorkspaceSwitcher';

const TerminalSessionWorkspace = lazy(() => import('@/modules/project-workspace/TerminalSessionWorkspace'));
const FileTree = lazy(() => import('@/modules/file-tree').then(module => ({ default: module.FileTree })));
const GitPanel = lazy(() => import('@/modules/git-panel').then(module => ({ default: module.GitPanel })));
const PluginTabContent = lazy(() => import('@/modules/plugins').then(module => ({ default: module.PluginTabContent })));
const BrowserUsePanel = lazy(() => import('@/modules/browser-use').then(module => ({ default: module.BrowserUsePanel })));
const TaskMasterPanel = lazy(() => import('@/modules/task-master').then(module => ({ default: module.TaskMasterPanel })));
const EditorSidebar = lazy(() => import('@/modules/code-editor').then(module => ({ default: module.EditorSidebar })));

type WorkspaceMainProps = {
  projects?: Project[];
  selectedProject: Project | null;
  overviewProject?: Project | null;
  selectedSession: ProjectSession | null;
  activeTab: AppTab;
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
  isMobile: boolean;
  mobileHeaderAction?: React.ReactNode;
  onMenuClick: () => void;
  isLoading: boolean;
  onNavigateToSession: (targetSessionId: string, options?: SessionNavigationOptions) => void;
  onSessionEstablished: (sessionId: string, context: SessionEstablishedContext) => void;
  onShowSettings: (tab?: SettingsMainTab) => void;
  externalMessageUpdate: number;
  newSessionTrigger: number;
  /** Switches the app to another project — used by the git panel's Worktrees view. */
  onProjectSelect: (project: Project) => void;
  onWorkspaceSessionSelect?: (session: ProjectSession, project: Project) => void;
  /** Silently re-syncs the sidebar project list after worktree projects change. */
  onProjectsRefresh: () => void;
  /** Persists a new title for a session; resolves false when the backend refuses it. Used by the header's inline rename. */
  onRenameSession: (sessionId: string, summary: string) => Promise<boolean>;
  /** Starts a fresh native conversation in the selected project folder. */
  onNewSession?: (project: Project) => void;
};

function matchesWorkspaceAgent(session: ProjectSession, agent: WorkspaceConversationAgent): boolean {
  return session.isArchived !== true && (session.__provider ?? session.provider) === agent.provider
    && (agent.provider !== 'acp' || session.agentId === agent.id);
}

async function findRecentWorkspaceSession(project: Project, agent: WorkspaceConversationAgent): Promise<ProjectSession | undefined> {
  const loaded = project.sessions ?? [];
  const match = loaded.find((session) => matchesWorkspaceAgent(session, agent));
  if (match) return match;
  let offset = loaded.length;
  let hasMore = project.sessionMeta?.hasMore ?? !project.sessions;
  while (hasMore) {
    const result = await readApiJson<{ sessions: ProjectSession[]; sessionMeta: { hasMore: boolean } }>(
      await api.projectSessions(project.projectId, { offset, limit: 100 }),
    );
    const session = result.sessions.find((candidate) => matchesWorkspaceAgent(candidate, agent));
    if (session) return session;
    offset += result.sessions.length;
    hasMore = result.sessions.length > 0 && result.sessionMeta.hasMore;
  }
}

/** Rendered by ProjectMainRegion to show the selected project's active tab: chat, files, shell, git, tasks, browser or a plugin. */
function WorkspaceMain({
  projects = [],
  selectedProject,
  overviewProject,
  selectedSession,
  activeTab,
  setActiveTab,
  ws,
  sendMessage,
  externalMessageUpdate,
  newSessionTrigger,
  isMobile,
  mobileHeaderAction,
  onMenuClick,
  isLoading,
  onNavigateToSession,
  onSessionEstablished,
  onShowSettings,
  onProjectSelect,
  onWorkspaceSessionSelect,
  onProjectsRefresh,
  onRenameSession,
  onNewSession,
}: WorkspaceMainProps) {
  // Hold the selected task until the new chat composer can accept it.
  const [researchDraft, setResearchDraft] = useState<{ projectId: string; trigger: number; text: string }>();
  const clearResearchDraft = useCallback(() => setResearchDraft(undefined), []);
  const pendingDraft = researchDraft?.projectId === selectedProject?.projectId && researchDraft?.trigger === newSessionTrigger
    ? researchDraft?.text : undefined;
  // A chat citation can open a bookmarked PDF at the position just being read.
  const [paperDestination, setPaperDestination] = useState<{ projectId: string; id: string; anchor: PaperEvidence }>();
  const projectId = selectedProject?.projectId;
  const paperDraft = useRef<((scope: string, text: string) => boolean) | null>(null);
  // A deep link owns only the first visit. Reopening the shelf should not jump to a stale citation.
  if (paperDestination && (activeTab !== 'papers' || paperDestination.projectId !== projectId)) setPaperDestination(undefined);
  const paperTarget = paperDestination?.projectId === projectId ? paperDestination : undefined;
  const openPaperLibrary = useCallback((id: string, anchor: PaperEvidence) => {
    if (!projectId) return;
    setPaperDestination({ projectId, id, anchor });
    setActiveTab('papers');
  }, [projectId, setActiveTab]);

  const [terminalTabHasOpened, setTerminalTabHasOpened] = useState(activeTab === 'terminal');
  // Increments after an account switch restarts the tmux session so an open terminal tab reattaches cleanly.
  const [terminalReconnectVersion, setTerminalReconnectVersion] = useState(0);
  // Controls the floating shell overlay so the CLI opens above the active tab without navigating away from chat.
  const [shellOverlayOpen, setShellOverlayOpen] = useState(activeTab === 'shell');
  // Restore the last workspace view after a sidebar command opens the shell overlay.
  const previousWorkspaceTab = useRef<AppTab | null>(null);
  useEffect(() => {
    if (activeTab === 'terminal') setTerminalTabHasOpened(true);
  }, [activeTab]);

  // Any external caller (command palette, restored tab) selecting 'shell' opens the floating overlay instead.
  useEffect(() => {
    if (activeTab === 'shell') {
      setShellOverlayOpen(true);
      setActiveTab(previousWorkspaceTab.current ?? (selectedSession ? 'chat' : 'overview'));
    } else {
      previousWorkspaceTab.current = activeTab;
    }
  }, [activeTab, selectedSession, setActiveTab]);
  const closeShellOverlay = useCallback(() => setShellOverlayOpen(false), []);

  // The host decides which CLI programs are installed and can be launched.
  const [workspaceAgents, setWorkspaceAgents] = useState<WorkspaceConversationAgent[]>([]);
  // The server reports public presets separately from agents that can be selected.
  const [missingAgents, setMissingAgents] = useState<WorkspaceTerminalAgent[]>([]);
  // Keep the last good list visible if a refresh fails.
  const [agentCheck, setAgentCheck] = useState<'loading' | 'ready' | 'failed'>('loading');
  const agentRequest = useRef<AbortController | null>(null);
  const selectionKey = `${selectedProject?.projectId ?? ''}:${selectedSession?.id ?? ''}`;
  const currentSelection = useRef<string | null>(null);
  useLayoutEffect(() => {
    currentSelection.current = selectionKey;
    return () => { currentSelection.current = null; };
  }, [selectionKey]);
  const refreshAgents = useCallback(() => {
    agentRequest.current?.abort();
    const controller = new AbortController();
    agentRequest.current = controller;
    void api.providers.workspaceAgents({ signal: controller.signal })
      .then((response) => readApiJson<{ data: WorkspaceConversationAgent[]; missing?: WorkspaceTerminalAgent[] }>(response))
      .then(({ data, missing }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data)) throw new Error('Invalid workspace agent list');
        setWorkspaceAgents(data);
        setMissingAgents(Array.isArray(missing) ? missing : []);
        setAgentCheck('ready');
      })
      .catch(() => { if (!controller.signal.aborted) setAgentCheck('failed'); });
  }, []);
  useEffect(() => {
    if (!isLoading) refreshAgents();
    return () => agentRequest.current?.abort();
  }, [isLoading, refreshAgents]);
  const agentProps = {
    agents: workspaceAgents, missingAgents, agentCheck,
    refreshAgents: () => {
      setAgentCheck('loading');
      refreshAgents();
    },
  };
  const workspaceAgent = workspaceAgents.find((agent) => agent.id === selectedSession?.agentId);
  const isAcpSession = selectedSession?.__provider === 'acp' || selectedSession?.provider === 'acp';

  const { showRawParameters, showThinking, showToolActivity, sendByCtrlEnter } = useUiPreferences();
  const { tasksEnabled, isTaskMasterInstalled } = useTasksSettings();
  const browserUseEnabled = useBrowserUseEnabled();
  const { terminalOwned, nativeSessionReady, refresh: refreshTerminalStatus } = useTerminalSessionStatus(selectedSession?.id ?? null, activeTab === 'chat');
  const handleTerminalReconnect = useCallback(() => {
    setTerminalReconnectVersion((version) => version + 1);
    refreshTerminalStatus();
  }, [refreshTerminalStatus]);

  useEffect(() => {
    window.addEventListener('cloudcli:codex-terminal-reconnected', handleTerminalReconnect);
    return () => {
      window.removeEventListener('cloudcli:codex-terminal-reconnected', handleTerminalReconnect);
    };
  }, [handleTerminalReconnect]);
  const selectedProvider = useSelectedProvider();
  const isCodex = (selectedSession?.__provider ?? selectedSession?.provider ?? selectedProvider) === 'codex';
  // Preserve creation intent across allocation/navigation, without starting a
  // CLI merely because the user opens an existing conversation's history.
  const [nativeBootstrapId, setNativeBootstrapId] = useState<string | null>(null);
  const needsNativeCodex = isCodex && !terminalOwned && (!selectedSession || nativeSessionReady === false
    || nativeBootstrapId === selectedSession.id);
  const establishNativeSession = useCallback((id: string, context: SessionEstablishedContext) => {
    setNativeBootstrapId(id);
    onSessionEstablished(id, context);
  }, [onSessionEstablished]);
  useEffect(() => {
    if (nativeBootstrapId && nativeBootstrapId === selectedSession?.id && nativeSessionReady && terminalOwned) {
      setNativeBootstrapId(null);
    }
  }, [nativeBootstrapId, nativeSessionReady, selectedSession?.id, terminalOwned]);

  useTaskMasterProjectSync(selectedProject);
  // The folder an in-chat `path/` reference asked to reveal. Held as an object
  // so that re-clicking the same folder is a new request the tree acts on.
  const [revealDirectory, setRevealDirectory] = useState<DirectoryRevealRequest | null>(null);

  const shouldShowTasksTab = Boolean(tasksEnabled && isTaskMasterInstalled);
  const shouldShowBrowserTab = browserUseEnabled;

  const {
    editingFile,
    editorWidth,
    editorExpanded,
    hasManualWidth,
    resizeHandleRef,
    handleFileOpen,
    handleCloseEditor,
    canCloseEditor,
    handleToggleEditorExpand,
    handleResizeStart,
    handleUnsavedChangesChange,
  } = useEditorSidebar({
    selectedProject,
    projects,
    isMobile,
  });

  const openWorkspace = useCallback(async (project: Project, agent: WorkspaceConversationAgent, startNew: boolean) => {
    const changesDirectory = selectedProject?.projectId !== project.projectId;
    if (changesDirectory && canCloseEditor?.() === false) return false;
    const clearDirectoryView = () => {
      if (changesDirectory) {
        handleCloseEditor?.();
        setRevealDirectory(null);
      }
    };
    if (!startNew && onWorkspaceSessionSelect) {
      const current = !changesDirectory && selectedSession && matchesWorkspaceAgent(selectedSession, agent) ? selectedSession : null;
      const session = current ?? await findRecentWorkspaceSession(project, agent);
      if (currentSelection.current !== selectionKey) return false;
      if (session) {
        clearDirectoryView();
        onWorkspaceSessionSelect(session, project);
        return true;
      }
    }

    const response = await api.providers.createSession({ provider: agent.provider, agentId: agent.id,
      projectPath: project.fullPath || project.path || '' });
    const { data } = await readApiJson<{ data: { sessionId: string; sessionName: string; agentId?: string } }>(response);
    if (!data?.sessionId) throw new Error('Session not allocated');
    if (currentSelection.current !== selectionKey) return false;
    clearDirectoryView();
    const context = { project, provider: agent.provider, agentId: data.agentId, summary: data.sessionName };
    if (agent.provider === 'codex') establishNativeSession(data.sessionId, context);
    else onSessionEstablished(data.sessionId, context);
    setActiveTab('chat');
    onNavigateToSession(data.sessionId);
    return true;
  }, [canCloseEditor, establishNativeSession, handleCloseEditor, onNavigateToSession, onSessionEstablished,
    onWorkspaceSessionSelect, selectedProject?.projectId, selectedSession, selectionKey, setActiveTab]);

  // Resolves bare/partial file references (e.g. links inside chat messages) to
  // real project files before opening them in the in-app editor.
  const resolvedFileOpen = useFileOpenResolver(selectedProject, handleFileOpen);

  useEffect(() => {
    if (!shouldShowTasksTab && activeTab === 'tasks') {
      setActiveTab('chat');
    }
  }, [shouldShowTasksTab, activeTab, setActiveTab]);

  useEffect(() => {
    if (!shouldShowBrowserTab && activeTab === 'browser') {
      setActiveTab('chat');
    }
  }, [shouldShowBrowserTab, activeTab, setActiveTab]);

  const showAllTasks = useCallback(() => setActiveTab('tasks'), [setActiveTab]);
  const openTerminal = useCallback(() => setActiveTab('terminal'), [setActiveTab]);

  const openFile = useCallback((filePath: string) => {
    if (handleFileOpen(filePath)) {
      setActiveTab('files');
    }
  }, [handleFileOpen, setActiveTab]);

  // Opens the editor side panel in place, keeping the current tab (e.g. chat).
  const openFileInEditor = useCallback((filePath: string, line?: number | null) => {
    resolvedFileOpen(filePath, undefined, line);
  }, [resolvedFileOpen]);

  // Directories cannot be read as text: reveal them in the file tree instead.
  const openDirectory = useCallback((directoryPath: string) => {
    setActiveTab('files');
    setRevealDirectory({ path: directoryPath });
  }, [setActiveTab]);

  const handleDirectoryRevealed = useCallback((request: DirectoryRevealRequest) => {
    setRevealDirectory((current) => current === request ? null : current);
  }, []);

  // Stable arguments keep usePaletteOpsRegister's effect from tearing down and
  // rewriting the whole palette registry on every render.
  usePaletteOpsRegister({ openFile, openFileInEditor, openDirectory });

  if (isLoading) {
    return <WorkspaceStateView mode="loading" isMobile={isMobile} onMenuClick={onMenuClick} mobileHeaderAction={mobileHeaderAction} />;
  }

  if (!selectedProject) {
    return <WorkspaceStateView mode="empty" isMobile={isMobile} onMenuClick={onMenuClick} mobileHeaderAction={mobileHeaderAction}
      workspaceAction={<WorkspaceSwitcher projects={projects} {...agentProps} selectedProject={null}
        preferredAgentId={selectedProvider} onOpenWorkspace={openWorkspace} onProjectsRefresh={onProjectsRefresh} />} />;
  }

  return (
    <div className="flex h-full flex-col">
      <WorkspaceHeader
        activeTab={activeTab}
        workspaceAgentLabel={workspaceAgent?.label}
        workspaceAction={<WorkspaceSwitcher projects={projects} {...agentProps} selectedProject={selectedProject}
          preferredAgentId={selectedSession?.agentId ?? selectedSession?.__provider ?? selectedProvider} compact={isMobile}
          onOpenWorkspace={openWorkspace} onProjectsRefresh={onProjectsRefresh} />}
        hideLiveTerminal={isAcpSession}
        setActiveTab={setActiveTab}
        shouldShowBrowserTab={shouldShowBrowserTab}
        onManagePlugins={() => onShowSettings('plugins')}
        selectedProject={selectedProject}
        selectedSession={selectedSession}
        shouldShowTasksTab={shouldShowTasksTab}
        isMobile={isMobile}
        mobileHeaderAction={mobileHeaderAction}
        onMenuClick={onMenuClick}
        onRenameSession={onRenameSession}
        onOpenFile={openFileInEditor}
      />

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className={`flex min-h-0 min-w-[200px] flex-col overflow-hidden ${editorExpanded ? 'hidden' : ''} flex-1`}>
          <div className={`h-full ${activeTab === 'overview' ? 'block' : 'hidden'}`}>
            <WorkspaceErrorBoundary showDetails>
              <ProjectOverview key={selectedProject.projectId} project={overviewProject ?? selectedProject}
                onNewSession={() => onNewSession?.(selectedProject)}
                onOpenSession={(id) => { setActiveTab('chat'); onNavigateToSession(id); }}
                onOpenPapers={() => setActiveTab('papers')}
                onStartResearch={onNewSession && ((text) => {
                  setResearchDraft({ projectId: selectedProject.projectId, trigger: newSessionTrigger + 1, text });
                  onNewSession(selectedProject);
                })}
                onOpenFiles={() => setActiveTab('files')} onOpenGit={() => setActiveTab('git')} onOpenFile={openFileInEditor} />
            </WorkspaceErrorBoundary>
          </div>
          <div className={`h-full ${activeTab === 'chat' ? 'flex flex-col' : 'hidden'}`}>
            <WorkspaceErrorBoundary showDetails>
              {needsNativeCodex && (
                <Suspense fallback={null}>
                  <TerminalSessionWorkspace
                    key={`${selectedProject.projectId}:${newSessionTrigger}`}
                    project={selectedProject} session={selectedSession}
                    isActive={activeTab === 'chat'} autoStartProvider="codex"
                    initialDraft={pendingDraft}
                    onNavigateToSession={onNavigateToSession} onSessionEstablished={establishNativeSession}
                    background onReady={refreshTerminalStatus}
                  />
                </Suspense>
              )}
              <div className="min-h-0 flex-1"><ChatInterface
                isActive={activeTab === 'chat'}
                researchDraft={!isCodex && !selectedSession ? pendingDraft : undefined}
                onResearchDraftInserted={clearResearchDraft}
                selectedProject={selectedProject}
                selectedSession={selectedSession}
                ws={ws}
                sendMessage={sendMessage}
                onFileOpen={handleFileOpen}
                onOpenPaperLibrary={openPaperLibrary}
                paperDraftRef={paperDraft}
                onNavigateToSession={onNavigateToSession}
                onSessionEstablished={onSessionEstablished}
                onShowSettings={onShowSettings}
                showRawParameters={showRawParameters}
                showThinking={showThinking}
                showToolActivity={showToolActivity}
                sendByCtrlEnter={sendByCtrlEnter}
                externalMessageUpdate={externalMessageUpdate}
                newSessionTrigger={newSessionTrigger}
                onShowAllTasks={tasksEnabled ? showAllTasks : null}
                onOpenTerminal={isAcpSession ? undefined : openTerminal}
                agentLabel={workspaceAgent?.label ?? (selectedSession?.agentId === 'agy' ? 'Antigravity' : selectedSession?.agentId)}
                onTerminalReconnect={handleTerminalReconnect}
                terminalOwned={isCodex || terminalOwned}
                terminalStarting={needsNativeCodex}
              /></div>
            </WorkspaceErrorBoundary>
          </div>

          {!isAcpSession && terminalTabHasOpened && <div className={`h-full ${activeTab === 'terminal' ? 'block' : 'hidden'}`}>
            <WorkspaceErrorBoundary showDetails>
              <Suspense fallback={null}>
                <TerminalSessionWorkspace
                  project={selectedProject}
                  session={selectedSession}
                  isActive={activeTab === 'terminal'}
                  reconnectVersion={terminalReconnectVersion}
                  onNavigateToSession={onNavigateToSession}
                  onSessionEstablished={onSessionEstablished}
                />
              </Suspense>
            </WorkspaceErrorBoundary>
          </div>}

          {activeTab === 'papers' && <WorkspaceErrorBoundary showDetails>
            <PaperLibrary key={selectedProject.projectId} projectId={selectedProject.projectId} initialPaperId={paperTarget?.id} initialAnchor={paperTarget?.anchor}
              onBrowseFiles={() => setActiveTab('files')}
              target={selectedSession ? getSessionTitle(selectedSession) : selectedProject.displayName}
              onDraft={text => {
                if (!paperDraft.current?.(selectedSession?.id ?? 'project:' + selectedProject.projectId, text)) return false;
                setActiveTab('chat');
                return true;
              }} />
          </WorkspaceErrorBoundary>}

          {activeTab === 'files' && (
            <div className="h-full overflow-hidden">
              <Suspense fallback={null}>
                <FileTree
                  key={selectedProject.projectId}
                  selectedProject={selectedProject}
                  onFileOpen={handleFileOpen}
                  revealDirectory={revealDirectory}
                  onDirectoryRevealed={handleDirectoryRevealed}
                />
              </Suspense>
            </div>
          )}

          {activeTab === 'git' && (
            <div className="h-full overflow-hidden">
              <Suspense fallback={null}>
                <GitPanel
                  selectedProject={selectedProject}
                  isMobile={isMobile}
                  onFileOpen={handleFileOpen}
                  onProjectSelect={onProjectSelect}
                  onProjectsRefresh={onProjectsRefresh}
                />
              </Suspense>
            </div>
          )}

          {shouldShowTasksTab && activeTab === 'tasks' && <Suspense fallback={null}><TaskMasterPanel isVisible /></Suspense>}

          {shouldShowBrowserTab && activeTab === 'browser' && (
            <div className="h-full overflow-hidden">
              <Suspense fallback={null}><BrowserUsePanel isVisible onShowSettings={onShowSettings} /></Suspense>
            </div>
          )}

          {activeTab.startsWith('plugin:') && (
            <div className="h-full overflow-hidden">
              <Suspense fallback={null}>
                <PluginTabContent
                  pluginName={activeTab.replace('plugin:', '')}
                  selectedProject={selectedProject}
                  selectedSession={selectedSession}
                />
              </Suspense>
            </div>
          )}
        </div>

        {editingFile && <Suspense fallback={null}><EditorSidebar
          editingFile={editingFile}
          isMobile={isMobile}
          editorExpanded={editorExpanded}
          editorWidth={editorWidth}
          hasManualWidth={hasManualWidth}
          resizeHandleRef={resizeHandleRef}
          onResizeStart={handleResizeStart}
          onCloseEditor={handleCloseEditor}
          onToggleEditorExpand={handleToggleEditorExpand}
          onUnsavedChangesChange={handleUnsavedChangesChange}
          projectPath={selectedProject.fullPath || selectedProject.path}
          fillSpace={activeTab === 'files'}
        /></Suspense>}
      </div>

      <ShellOverlayDialog
        open={shellOverlayOpen}
        project={selectedProject}
        onClose={closeShellOverlay}
      />
    </div>
  );
}

export default React.memo(WorkspaceMain);
