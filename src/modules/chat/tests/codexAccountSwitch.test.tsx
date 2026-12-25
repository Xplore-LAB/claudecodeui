import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import CodexAccountSwitch from '@/modules/chat/composer/CodexAccountSwitch';
import { api } from '@/shared/api';

const accounts = [
  { slot: 'first', email: null, active: true },
  { slot: 'second', email: null, active: false },
];

beforeAll(async () => { await i18n.loadNamespaces(['chat', 'sidebar']); });

test('the current conversation waits for readiness before showing an account switch as complete', async () => {
  const state = (entries: typeof accounts, activeSlot: string) => Response.json({ success: true, data: { accounts: entries, activeSlot } });
  const quota = vi.spyOn(api.providers, 'codexQuota').mockImplementation(async () =>
    Response.json({ data: { windows: [{ durationMinutes: 300, remainingPercent: 42 }] } }));
  const list = vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(state(accounts, 'first'));
  const reconnect = vi.spyOn(api, 'switchTerminalAccount').mockResolvedValue(state(
    accounts.map(account => ({ ...account, active: account.slot === 'second' })), 'second',
  ));
  try {
    const onConnected = vi.fn();
    const onSwitchingChange = vi.fn();
    const view = render(<CodexAccountSwitch sessionId="original" busy onConnected={onConnected} onSwitchingChange={onSwitchingChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch Codex account' }));
    const second = await screen.findByRole<HTMLButtonElement>('button', { name: 'second' });
    await screen.findByText(/42%/);
    expect(second.disabled).toBe(true);
    expect(reconnect).not.toHaveBeenCalled();

    view.rerender(<CodexAccountSwitch sessionId="original" busy={false} onConnected={onConnected} onSwitchingChange={onSwitchingChange} />);
    fireEvent.click(second);
    await screen.findByText('This conversation is connected. You can send your draft.');
    expect(reconnect).toHaveBeenCalledWith('original', 'second');
    expect(onSwitchingChange.mock.calls).toEqual([[true], [false]]);
    expect(onConnected).toHaveBeenCalledOnce();
  } finally {
    quota.mockRestore();
    list.mockRestore();
    reconnect.mockRestore();
  }
});

test('offers one-click force restart recovery when the terminal reports busy', async () => {
  const state = (entries: typeof accounts, activeSlot: string) => Response.json({ success: true, data: { accounts: entries, activeSlot } });
  const list = vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(state(accounts, 'first'));
  const reconnect = vi.spyOn(api, 'switchTerminalAccount')
    .mockResolvedValueOnce(Response.json({
      success: false,
      error: { code: 'CODEX_ACCOUNT_TERMINAL_BUSY', message: 'busy' },
    }, { status: 409 }))
    .mockResolvedValueOnce(state(
      accounts.map(account => ({ ...account, active: account.slot === 'second' })), 'second',
    ));
  try {
    const onConnected = vi.fn();
    render(<CodexAccountSwitch sessionId="original" busy={false} onConnected={onConnected} onSwitchingChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch Codex account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'second' }));

    const forceButton = await screen.findByRole('button', { name: 'Force restart terminal and switch' });
    fireEvent.click(forceButton);
    await screen.findByText('This conversation is connected. You can send your draft.');
    expect(reconnect).toHaveBeenNthCalledWith(2, 'original', 'second', { force: true });
    expect(onConnected).toHaveBeenCalledOnce();
  } finally {
    list.mockRestore();
    reconnect.mockRestore();
  }
});
