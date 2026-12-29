import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { ResourceCenter } from '@/modules/host-panel/ResourceCenter';
import { api } from '@/shared/api';
import { Dialog, DialogContent } from '@/shared/ui';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/api', () => ({
  api: { terminalResources: vi.fn(), terminalPower: vi.fn(), setTerminalAutomatic: vi.fn() },
  readApiJson: async (r: Response) => r.json(),
}));

test('power controls confirm a single sleep and keep pending queues out of candidates', async () => {
  const sample = {
    auto: true, at: 1, memory: { total: 10240, available: 500, free: 100, sharedGpu: 0, swap: 0, swapUsed: 0, low: true },
    sessions: [
      { id: 'a', title: 'Candidate A', status: 'candidate', queued: 0, canSleep: true, mib: 315, idle: 36000000 },
      { id: 'b', title: 'Protected B', status: 'running', queued: 1, canSleep: false, mib: 500 },
      { id: 'c', title: 'Sleeping C', status: 'sleeping', queued: 0, canSleep: false, mib: 0 },
    ],
  };
  vi.mocked(api.terminalResources).mockImplementation(async () => new Response(JSON.stringify({ data: sample })));
  vi.mocked(api.terminalPower).mockResolvedValue(new Response('{}'));
  const view = render(<ResourceCenter />);
  await screen.findByText('Candidate A');
  expect(screen.getByText('low')).toBeTruthy();
  expect(screen.getAllByText('sleep')).toHaveLength(1);
  fireEvent.click(screen.getByText('sleep'));
  expect(api.terminalPower).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('verify'));
  await waitFor(() => expect(api.terminalPower).toHaveBeenCalledWith('a', 'sleep'));
  await screen.findByText('done');
  fireEvent.click(screen.getByText('queued 1'));
  expect(screen.queryByText('Candidate A')).toBeNull();
  expect(screen.getByText('Protected B')).toBeTruthy();
  expect(screen.queryByText('sleep')).toBeNull();
  fireEvent.click(screen.getByText('sleeping 1'));
  fireEvent.click(screen.getByText('wake'));
  await waitFor(() => expect(api.terminalPower).toHaveBeenCalledWith('c', 'wake'));
  view.unmount();
  expect(vi.mocked(api.terminalResources).mock.calls.at(-1)?.[0]?.signal?.aborted).toBe(true);
});

test('only the selected session changes its keep-awake policy from the secondary menu', async () => {
  const active = { id: 'a', title: 'Idle A', keep: false, status: 'idle', canSleep: true, queued: 0, idle: 60000, mib: 240 };
  const sample = {
    auto: true, at: 1, memory: { total: 8192, available: 4096, free: 1000, sharedGpu: 0, swap: 0, swapUsed: 0, low: false },
    sessions: [active, { ...active, title: 'Other B', id: 'b' },
      { ...active, title: 'Sleeping C', id: 'c', mib: 0, status: 'sleeping', canSleep: false }],
  };
  vi.mocked(api.terminalResources).mockImplementation(async () => new Response(JSON.stringify({ data: sample })));
  const power = vi.mocked(api.terminalPower).mockReset().mockImplementation(async (_, action) => {
    active.keep = action === 'keep';
    active.canSleep = !active.keep;
    return new Response('{}');
  });
  render(<Dialog defaultOpen><DialogContent aria-label="resources"><ResourceCenter /></DialogContent></Dialog>);
  const row = within((await screen.findByText('Idle A')).closest('li')!);
  const more = () => row.getByRole('button', { name: 'more' });
  expect(screen.queryByText('keep')).toBeNull();
  expect(screen.getAllByRole('button', { name: 'more' })).toHaveLength(2);
  fireEvent.click(row.getByText('sleep'));
  fireEvent.click(more());
  expect(screen.queryByText('verify')).toBeNull();
  expect(screen.getByRole('menuitem').textContent).toContain('keepHint');
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(power).not.toHaveBeenCalled();
  fireEvent.click(more());
  fireEvent.click(screen.getByRole('menuitem'));
  await row.findByText('kept');
  expect(power).toHaveBeenCalledWith('a', 'keep');
  expect(screen.queryByText('unpin')).toBeNull();
  expect(row.queryByText('sleep')).toBeNull();
  fireEvent.click(more());
  fireEvent.click(screen.getByText('unpin'));
  await row.findByText('sleep');
  expect(power).toHaveBeenLastCalledWith('a', 'auto');
  expect(power).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('kept')).toBeNull();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});
