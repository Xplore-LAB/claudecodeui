import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';

import type { LLMProvider, Project, ProjectSession } from '@/shared/types';

const mocks = vi.hoisted(() => ({
  provider: 'codex' as LLMProvider,
  status: { terminalOwned: false, nativeSessionReady: null as boolean | null, refresh: () => {} },
  native: vi.fn(), chat: vi.fn(),
}));
vi.mock('@/shared/hooks/useSelectedProvider', () => ({ useSelectedProvider: () => mocks.provider }));
vi.mock('@/modules/project-workspace/hooks/useTerminalSessionStatus', () => ({ useTerminalSessionStatus: () => mocks.status }));
vi.mock('@/shared/context/UiPreferencesContext', () => ({ useUiPreferences: () => ({}) }));
vi.mock('@/modules/task-master', () => ({
  useTasksSettings: () => ({}), useTaskMasterProjectSync: () => {}, TaskMasterPanel: () => null,
}));
vi.mock('@/modules/browser-use', () => ({ useBrowserUseEnabled: () => false, BrowserUsePanel: () => null }));
vi.mock('@/modules/code-editor', () => ({
  useEditorSidebar: () => ({ handleFileOpen: () => false }), EditorSidebar: () => null,
}));
vi.mock('@/modules/project-workspace/hooks/useFileOpenResolver', () => ({ useFileOpenResolver: () => () => {} }));
vi.mock('@/modules/command-palette', () => ({ usePaletteOpsRegister: () => {} }));
vi.mock('@/modules/chat', () => ({ ChatInterface: (props: unknown) => {
  mocks.chat(props); return <div data-testid="visual-chat" />;
} }));
vi.mock('@/modules/project-workspace/TerminalSessionWorkspace', () => ({ default: (props: { isActive: boolean; background?: boolean }) => {
  mocks.native(props); return props.isActive && !props.background ? <div data-testid="native-cli" /> : null;
} }));
vi.mock('@/modules/project-workspace/WorkspaceHeader', () => ({ default: () => null }));
vi.mock('@/modules/project-workspace/WorkspaceErrorBoundary', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/modules/project-workspace/WorkspaceStateView', () => ({ default: () => <div data-testid="loading-session" /> }));
vi.mock('@/modules/file-tree', () => ({ FileTree: () => null }));
vi.mock('@/modules/standalone-shell', () => ({ StandaloneShell: () => null }));
vi.mock('@/modules/git-panel', () => ({ GitPanel: () => null }));
vi.mock('@/modules/plugins', () => ({ PluginTabContent: () => null }));

import WorkspaceMain from '@/modules/project-workspace/WorkspaceMain';

const project: Project = { projectId: 'native-test', fullPath: '/workspace', displayName: 'Native test' };
const noop = () => {};
function workspace(session: ProjectSession | null = null) {
  return <WorkspaceMain selectedProject={project} selectedSession={session}
    activeTab="chat" setActiveTab={noop} ws={null} sendMessage={noop} isMobile={false}
    onMenuClick={noop} isLoading={false} onNavigateToSession={noop} onSessionEstablished={noop}
    onShowSettings={noop} externalMessageUpdate={0} newSessionTrigger={1} onProjectSelect={noop}
    onProjectsRefresh={noop} onRenameSession={async () => true} />;
}
function show(session: ProjectSession | null = null) {
  return render(workspace(session));
}

beforeEach(() => {
  mocks.provider = 'codex';
  mocks.status = { terminalOwned: false, nativeSessionReady: null, refresh: () => {} };
  mocks.native.mockClear(); mocks.chat.mockClear();
});

test('a new Codex conversation displays chat while bootstrapping the CLI in the background', async () => {
  show();
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(screen.queryByTestId('native-cli')).toBeNull();
  expect(mocks.chat.mock.calls[0][0]).toMatchObject({ terminalOwned: true, terminalStarting: true });
  await waitFor(() => expect(mocks.native.mock.calls.find(([props]) => props.isActive)?.[0])
    .toMatchObject({ autoStartProvider: 'codex', session: null, background: true }));
});

test('an allocated Codex draft starts its CLI instead of allocating another SDK thread', () => {
  mocks.status.nativeSessionReady = false;
  show({ id: 'pending', __provider: 'codex' });
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(screen.queryByTestId('native-cli')).toBeNull();
  expect(mocks.chat.mock.calls[0][0]).toMatchObject({ terminalOwned: true, terminalStarting: true });
});

test('opening an existing conversation is not blocked while native status is unknown', () => {
  show({ id: 'pending', __provider: 'codex' });
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(screen.queryByTestId('native-cli')).toBeNull();
});

test('a running native session uses the existing visual chat and terminal composer', () => {
  mocks.status = { terminalOwned: true, nativeSessionReady: true, refresh: () => {} };
  show({ id: 'mapped', __provider: 'codex' });
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(mocks.chat.mock.calls[0][0]).toMatchObject({ terminalOwned: true });
});

test('an idle existing Codex session uses the terminal composer without launching a CLI on open', () => {
  mocks.status.nativeSessionReady = true;
  show({ id: 'existing', __provider: 'codex' });
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(mocks.chat.mock.calls[0][0]).toMatchObject({ terminalOwned: true, terminalStarting: false });
  expect(screen.queryByTestId('native-cli')).toBeNull();
});

test('a newly allocated session keeps chat visible and becomes sendable before the first native record', () => {
  const view = show();
  const nativeProps = mocks.native.mock.calls.find(([props]) => props.isActive)?.[0];
  act(() => nativeProps.onSessionEstablished('fresh-native', { project, provider: 'codex' }));
  view.rerender(workspace({ id: 'fresh-native', __provider: 'codex' }));
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(screen.queryByTestId('native-cli')).toBeNull();
  mocks.status = { terminalOwned: true, nativeSessionReady: false, refresh: () => {} };
  view.rerender(workspace({ id: 'fresh-native', __provider: 'codex' }));
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(mocks.chat.mock.lastCall?.[0]).toMatchObject({ terminalOwned: true, terminalStarting: false });
  mocks.status = { terminalOwned: true, nativeSessionReady: true, refresh: () => {} };
  view.rerender(workspace({ id: 'fresh-native', __provider: 'codex' }));
  mocks.status = { terminalOwned: false, nativeSessionReady: true, refresh: () => {} };
  view.rerender(workspace({ id: 'fresh-native', __provider: 'codex' }));
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
  expect(screen.queryByTestId('native-cli')).toBeNull();
});

test('other providers retain their existing conversation path', () => {
  mocks.provider = 'claude';
  show();
  expect(screen.getByTestId('visual-chat')).toBeTruthy();
});
