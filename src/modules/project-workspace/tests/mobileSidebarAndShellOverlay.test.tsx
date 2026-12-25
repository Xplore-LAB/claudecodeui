import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import ShellOverlayDialog from '@/modules/project-workspace/ShellOverlayDialog';
import WorkspaceTabs from '@/modules/project-workspace/WorkspaceTabs';
import { useProjectsState } from '@/modules/project-workspace/hooks/useProjectsState';
import { useDeviceSettings } from '@/shared/hooks/useDeviceSettings';
import type { Project } from '@/shared/types';

vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [
    { name: 'agent-monitor', enabled: true, displayName: 'Agent Monitor' },
    { name: 'project-tool', enabled: true, displayName: 'Project Tool' },
  ] }),
  PluginIcon: () => null,
}));

vi.mock('@/modules/standalone-shell', () => ({
  StandaloneShell: ({ project, isActive }: { project?: Project | null; isActive?: boolean }) => (
    <div data-testid="mock-standalone-shell" data-project={project?.projectId} data-active={String(Boolean(isActive))} />
  ),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const SAMPLE_PROJECT: Project = {
  projectId: 'project-1',
  name: 'demo',
  displayName: 'Demo Workspace',
  path: '/tmp/demo',
  fullPath: '/tmp/demo',
};

test.each([
  { width: 390, sidebarStaysOpen: false },
  { width: 1024, sidebarStaysOpen: true },
])('selecting a conversation at $width px leaves the sidebar open: $sidebarStaysOpen', async ({ width, sidebarStaysOpen }) => {
  vi.stubGlobal('innerWidth', width);
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json([]));
  const navigate = vi.fn();

  const { result } = renderHook(() => {
    const { isMobile } = useDeviceSettings({ mobileBreakpoint: 1024, trackPWA: false });
    return useProjectsState({
      sessionId: undefined,
      lastSessionStorageKey: 'test:last-session',
      navigate,
      subscribe: () => () => {},
      isMobile,
      isSessionProcessing: () => false,
    });
  });

  await act(async () => {
    result.current.setSidebarOpen(true);
    result.current.handleProjectSelect(SAMPLE_PROJECT);
  });
  expect(result.current.sidebarOpen).toBe(true);

  act(() => {
    result.current.handleSessionSelect(
      { id: 'session-other', __projectId: 'project-2' },
      { ...SAMPLE_PROJECT, projectId: 'project-2' },
    );
  });
  expect(result.current.sidebarOpen).toBe(sidebarStaysOpen);
  expect(navigate).toHaveBeenLastCalledWith('/session/session-other');
});

test('general tools route shell launches to the floating workspace overlay', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['common']);
  const setActiveTab = vi.fn();

  render(
    <WorkspaceTabs
      placement="general"
      activeTab="chat"
      setActiveTab={setActiveTab}
      showLabels
    />,
  );

  fireEvent.click(screen.getByRole('tab', { name: '命令行' }));
  expect(setActiveTab).toHaveBeenCalledWith('shell');
  expect(screen.getByRole('tab', { name: 'Agent Monitor' })).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Project Tool' })).toBeNull();
  expect(screen.queryByRole('tab', { name: '会话' })).toBeNull();

  const onClose = vi.fn();
  const { rerender } = render(
    <ShellOverlayDialog open project={SAMPLE_PROJECT} onClose={onClose} />,
  );

  await act(async () => {});
  const dialog = screen.getByRole('dialog', { name: '命令行' });
  expect(dialog).toBeTruthy();
  expect(dialog.textContent).toContain('Demo Workspace');
  expect(screen.getByTestId('mock-standalone-shell').getAttribute('data-project')).toBe('project-1');

  // Pressing Escape inside the terminal must not close the overlay.
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  expect(onClose).toHaveBeenCalledTimes(1);

  rerender(<ShellOverlayDialog open={false} project={SAMPLE_PROJECT} onClose={onClose} />);
  expect(screen.queryByRole('dialog', { name: '命令行' })).toBeNull();
});
