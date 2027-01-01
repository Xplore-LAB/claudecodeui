import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceTools from '@/modules/project-workspace/WorkspaceTools';

vi.mock('@/modules/auth', () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock('@/modules/plugins', () => ({
  usePlugins: () => ({ plugins: [
    { name: 'agent-monitor', displayName: 'Agent Monitor', enabled: true },
    { name: 'off', displayName: 'Hidden Plugin', enabled: false },
  ] }),
  PluginIcon: () => null,
  DshGoPluginPanels: () => null,
}));

afterEach(() => localStorage.clear());

function renderTools() {
  const select = vi.fn();
  const manage = vi.fn();
  const view = render(<WorkspaceTools activeTab="chat" onSelect={select} onManagePlugins={manage}
    shouldShowTasksTab={false} shouldShowBrowserTab={false} hideLiveTerminal />);
  return { select, manage, ...view };
}

test('the launcher respects feature gates and Enter only opens a single matching tool', async () => {
  const { select } = renderTools();
  fireEvent.click(await screen.findByRole('button', { name: 'Tools and plugins' }));
  const field = await screen.findByRole('searchbox');
  for (const name of ['Live terminal', 'Browser', 'Tasks', 'Hidden Plugin']) {
    expect(screen.queryByRole('button', { name })).toBeNull();
  }
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(select).not.toHaveBeenCalled();
  fireEvent.change(field, { target: { value: 'DOI' } });
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(select).toHaveBeenCalledWith('papers');
});

test('pins survive reopening, searches do not, and management remains available without matches', async () => {
  const first = renderTools();
  fireEvent.click(await screen.findByRole('button', { name: 'Tools and plugins' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Pin Papers' }));
  first.unmount();
  const { manage } = renderTools();
  fireEvent.click(await screen.findByRole('button', { name: 'Tools and plugins' }));
  expect(await screen.findByRole('button', { name: 'Unpin Papers' })).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing-example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Manage plugins' }));
  expect(manage).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Tools and plugins' }));
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
});
