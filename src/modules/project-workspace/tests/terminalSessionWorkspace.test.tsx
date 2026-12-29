import { act, fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { StrictMode } from 'react';
import '@/modules/i18n';
import type { Project } from '@/shared/types';

const mocks = vi.hoisted(() => ({ create: vi.fn(), shell: vi.fn(), bootstrap: vi.fn() }));
vi.mock('@/modules/shell', () => ({ AgentTerminalBootstrap: (props: unknown) => {
  mocks.bootstrap(props); return null;
} }));
vi.mock('@/shared/api', () => ({ api: { providers: { createSession: mocks.create } } }));
vi.mock('@/shared/selectedProvider', () => ({ writeSelectedProvider: vi.fn() }));
vi.mock('@/modules/standalone-shell', () => ({ StandaloneShell: (props: unknown) => {
  mocks.shell(props);
  return <div data-testid="real-terminal" />;
} }));
import TerminalSessionWorkspace from '@/modules/project-workspace/TerminalSessionWorkspace';

const project: Project = { projectId: 'test', fullPath: '/workspace', displayName: 'Test' };
afterEach(() => { cleanup(); vi.clearAllMocks(); });

test('an existing conversation connects only to the shared terminal', () => {
  render(<TerminalSessionWorkspace project={project} session={{ id: 'app-session', __provider: 'codex' }}
    isActive onSessionEstablished={vi.fn()} onNavigateToSession={vi.fn()} />);
  expect(screen.getByTestId('real-terminal')).toBeTruthy();
  expect(mocks.shell.mock.calls[0][0]).toMatchObject({ persistent: true, session: { id: 'app-session' } });
  expect(mocks.create).not.toHaveBeenCalled();
});

test('a new terminal gets a stable server session id before navigation', async () => {
  mocks.create.mockResolvedValue({ ok: true, json: async () => ({ data: { sessionId: 'new-app-id', sessionName: 'Terminal' } }) });
  const established = vi.fn();
  const navigate = vi.fn();
  render(<TerminalSessionWorkspace project={project} session={null} isActive
    onSessionEstablished={established} onNavigateToSession={navigate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('new-app-id'));
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', projectPath: '/workspace' });
  expect(established).toHaveBeenCalledWith('new-app-id', { project, provider: 'codex', summary: 'Terminal' });
});

test('failed allocation does not launch or navigate to a second agent', async () => {
  mocks.create.mockResolvedValue({ ok: false, status: 503 });
  const navigate = vi.fn();
  render(<TerminalSessionWorkspace project={project} session={null} isActive
    onSessionEstablished={vi.fn()} onNavigateToSession={navigate} />);
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('503'));
  expect(mocks.shell).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});

test('the ordinary Codex new-session path allocates once under StrictMode without another button press', async () => {
  mocks.create.mockResolvedValue({ ok: true, json: async () => ({ data: { sessionId: 'native-app-id', sessionName: 'Native' } }) });
  const established = vi.fn();
  const navigate = vi.fn();
  render(<StrictMode><TerminalSessionWorkspace project={project} session={null} isActive autoStartProvider="codex"
    onSessionEstablished={established} onNavigateToSession={navigate} /></StrictMode>);
  await waitFor(() => expect(navigate).toHaveBeenCalledWith('native-app-id'));
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({ provider: 'codex', projectPath: '/workspace' });
});

test('an inactive Codex draft never creates a background session', () => {
  render(<TerminalSessionWorkspace project={project} session={null} isActive={false} autoStartProvider="codex"
    onSessionEstablished={vi.fn()} onNavigateToSession={vi.fn()} />);
  expect(mocks.create).not.toHaveBeenCalled();
});

test('background startup never renders xterm and exposes a retry when it fails', () => {
  const ready = vi.fn();
  render(<TerminalSessionWorkspace project={project} session={{ id: 'background', __provider: 'codex' }}
    isActive background onReady={ready} onSessionEstablished={vi.fn()} onNavigateToSession={vi.fn()} />);
  expect(screen.queryByTestId('real-terminal')).toBeNull();
  expect(screen.getByRole('status')).toBeTruthy();
  act(() => mocks.bootstrap.mock.lastCall?.[0].onError('Launch rejected'));
  expect(screen.getByRole('alert').textContent).toContain('Launch rejected');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  act(() => mocks.bootstrap.mock.lastCall?.[0].onReady());
  expect(ready).toHaveBeenCalledTimes(1);
  expect(mocks.create).not.toHaveBeenCalled();
});

test('automatic allocation failure stays visible and never loops or starts an SDK fallback', async () => {
  mocks.create.mockResolvedValue({ ok: false, status: 503 });
  render(<TerminalSessionWorkspace project={project} session={null} isActive autoStartProvider="codex"
    onSessionEstablished={vi.fn()} onNavigateToSession={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('503'));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.shell).not.toHaveBeenCalled();
});

test('a research shortcut seeds only the allocated conversation, once, and waits for the active tab', async () => {
  const { readDraftText, writeDraftText } = await import('@/shared/chatDrafts');
  const navigate = vi.fn();
  const established = vi.fn();
  const props = { project, session: null, autoStartProvider: 'codex' as const, initialDraft: 'Plan the experiment',
    onSessionEstablished: established, onNavigateToSession: navigate };
  let finish!: () => void;
  mocks.create.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ ok: true, json: async () => ({ data: { sessionId: 'study' } }) });
  }));
  const view = render(<TerminalSessionWorkspace {...props} isActive />);
  view.rerender(<TerminalSessionWorkspace {...props} isActive={false} />);
  await act(async () => { finish(); });
  expect(navigate).not.toHaveBeenCalled();
  view.rerender(<TerminalSessionWorkspace {...props} isActive />);
  expect(navigate).toHaveBeenCalledWith('study');
  expect(readDraftText('study')).toBe('Plan the experiment');
  expect(readDraftText('project:test')).toBe('');
  writeDraftText('study', 'edited');
  view.rerender(<TerminalSessionWorkspace {...props} isActive />);
  expect(readDraftText('study')).toBe('edited');
  expect(established).toHaveBeenCalledTimes(1);
});

test('a late allocation after leaving the workspace does not change conversations', async () => {
  const navigate = vi.fn();
  const established = vi.fn();
  let finish!: () => void;
  mocks.create.mockReturnValueOnce(new Promise(resolve => {
    finish = () => resolve({ ok: true, json: async () => ({ data: { sessionId: 'late' } }) });
  }));
  const view = render(<TerminalSessionWorkspace project={project} session={null} isActive autoStartProvider="codex"
    onSessionEstablished={established} onNavigateToSession={navigate} />);
  view.unmount();
  await act(async () => { finish(); });
  expect(established).not.toHaveBeenCalled();
  expect(navigate).not.toHaveBeenCalled();
});
