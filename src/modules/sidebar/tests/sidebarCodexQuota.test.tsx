import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import SidebarFooter from '@/modules/sidebar/SidebarFooter';
import { api } from '@/shared/api';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

test('Codex quota appears immediately above settings and refreshes while the page is visible', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.stubEnv('VITE_HOST_PANEL', '1');
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: { activeSlot: null, activeEmail: null, accounts: [] },
  }));
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const quota = vi.spyOn(api.providers, 'codexQuota');
  const resetsAt = 1_800_000_000;
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      windows: [{ durationMinutes: 10_080, remainingPercent: 75, resetsAt }],
      resetCards: { availableCount: 2, expirations: [1_900_000_000] },
    },
  }));
  quota.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 0, resetsAt: null }] },
  }));
  const settings = vi.fn();

  const { unmount } = render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={settings}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );
  await act(async () => {});
  expect(screen.getByRole('button', { name: '服务器管理' })).toBeTruthy();
  const section = screen.getByText('Codex 额度').closest('details')!;
  expect(section.textContent).toContain('7 天 · 剩余 75%');
  expect(section.querySelector('time')?.dateTime).toBe(new Date(resetsAt * 1000).toISOString());
  expect(screen.getByText('重置卡 · 剩余 2 张')).toBeTruthy();
  expect(section.querySelectorAll('time')[1]?.dateTime).toBe(new Date(1_900_000_000 * 1000).toISOString());
  expect(screen.getByText('有重置卡未提供到期时间')).toBeTruthy();
  const settingsButton = screen.getByRole('button', { name: '设置' });
  expect(section.nextElementSibling?.contains(settingsButton)).toBe(true);

  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByText('Codex 额度暂不可用')).toBeTruthy();
  hidden.mockReturnValue(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(quota).toHaveBeenCalledTimes(2);

  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(screen.getByText('Codex 额度').closest('summary')?.textContent).toContain('5 小时 · 剩余 0%');
  expect(screen.getByText('Codex 额度').closest('details')!.querySelector('time')).toBeNull();
  unmount();
  expect(quota.mock.calls[2][0].aborted).toBe(true);
});

test('supports one-click Codex account switching and inline device-code login', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));

  const quota = vi.spyOn(api.providers, 'codexQuota');
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 12, resetsAt: null }] },
  }));
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 95, resetsAt: null }] },
  }));
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 95, resetsAt: null }] },
  }));

  const accounts = vi.spyOn(api.providers, 'codexAccounts');
  accounts.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      activeSlot: 'acc1',
      activeEmail: 'one@example.com',
      accounts: [
        { slot: 'acc1', email: 'one@example.com', plan: 'plus', accountId: 'a1', authMode: 'chatgpt', active: true },
        { slot: 'acc2', email: 'two@example.com', plan: 'prolite', accountId: 'a2', authMode: 'chatgpt', active: false },
      ],
    },
  }));
  accounts.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      activeSlot: 'acc2',
      activeEmail: 'two@example.com',
      accounts: [
        { slot: 'acc1', email: 'one@example.com', plan: 'plus', accountId: 'a1', authMode: 'chatgpt', active: false },
        { slot: 'acc2', email: 'two@example.com', plan: 'prolite', accountId: 'a2', authMode: 'chatgpt', active: true },
        { slot: 'acc3', email: 'three@example.com', plan: 'pro', accountId: 'a3', authMode: 'chatgpt', active: false },
      ],
    },
  }));

  const switchSpy = vi.spyOn(api.providers, 'switchCodexAccount').mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      activeSlot: 'acc2',
      activeEmail: 'two@example.com',
      accounts: [
        { slot: 'acc1', email: 'one@example.com', plan: 'plus', accountId: 'a1', authMode: 'chatgpt', active: false },
        { slot: 'acc2', email: 'two@example.com', plan: 'prolite', accountId: 'a2', authMode: 'chatgpt', active: true },
      ],
    },
  }));

  const startLoginSpy = vi.spyOn(api.providers, 'startCodexAccountLogin').mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      loginId: 'login-1',
      status: 'pending',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'WXYZ-12345',
      slot: null,
      email: null,
      error: null,
    },
  }));

  const pollLoginSpy = vi.spyOn(api.providers, 'codexAccountLoginStatus').mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      loginId: 'login-1',
      status: 'completed',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'WXYZ-12345',
      slot: 'acc3',
      email: 'three@example.com',
      error: null,
    },
  }));

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={vi.fn()}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );

  await act(async () => {});
  expect(screen.getByText('Codex 额度').closest('summary')?.textContent).toContain('5 小时 · 剩余 12%');
  expect(screen.queryByRole('button', { name: '切换下一个 Codex 账号' })).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByText('two@example.com').closest('button')!);
  });

  expect(switchSpy).toHaveBeenCalledWith('acc2');
  expect(screen.getByText('Codex 额度').closest('summary')?.textContent).toContain('acc2');
  expect(screen.getByText('Codex 额度').closest('summary')?.textContent).toContain('5 小时 · 剩余 95%');

  const popupReplace = vi.fn();
  const fakePopup = {
    closed: false,
    opener: window,
    location: { replace: popupReplace },
    close: vi.fn(),
  } as unknown as Window;
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup);
  const writeTextSpy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeTextSpy },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '添加账号' }));
  });
  expect(startLoginSpy).toHaveBeenCalledTimes(1);
  expect(openSpy).toHaveBeenCalledWith('', '_blank');
  expect(writeTextSpy).toHaveBeenCalledWith('WXYZ-12345');
  expect(popupReplace).toHaveBeenCalledWith('https://auth.openai.com/codex/device');
  expect(screen.getByText('WXYZ-12345')).toBeTruthy();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(pollLoginSpy).toHaveBeenCalledWith('login-1', expect.any(AbortSignal));
  expect(screen.getByText('已保存账号 acc3，点击即可切换')).toBeTruthy();
  expect(screen.getByText('three@example.com')).toBeTruthy();
});

test('launches external browser directly in Android App without opening a blank page', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Android CloudCLIAndroid/0.9.0');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));
  vi.spyOn(api.providers, 'codexQuota').mockResolvedValue(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 50, resetsAt: null }] },
  }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: {
      activeSlot: 'acc1',
      activeEmail: 'one@example.com',
      accounts: [
        { slot: 'acc1', email: 'one@example.com', plan: 'plus', accountId: 'a1', authMode: 'chatgpt', active: true },
      ],
    },
  }));
  vi.spyOn(api.providers, 'startCodexAccountLogin').mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      loginId: 'android-login-1',
      status: 'pending',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'APP1-54321',
      slot: null,
      email: null,
      error: null,
    },
  }));
  const pollSpy = vi.spyOn(api.providers, 'codexAccountLoginStatus').mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      loginId: 'android-login-1',
      status: 'completed',
      verificationUrl: 'https://auth.openai.com/codex/device',
      userCode: 'APP1-54321',
      slot: 'acc2',
      email: 'two@example.com',
      error: null,
    },
  }));
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={vi.fn()}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );

  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '添加账号' }));
  });

  // Never open about:blank on Android WebView; jump straight to the external login URL.
  expect(openSpy).toHaveBeenCalledTimes(1);
  expect(openSpy).toHaveBeenCalledWith('https://auth.openai.com/codex/device', '_blank', 'noopener,noreferrer');

  // Returning to the app triggers an immediate completion poll.
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(pollSpy).toHaveBeenCalledWith('android-login-1', expect.any(AbortSignal));
  expect(screen.getByText('已保存账号 acc2，点击即可切换')).toBeTruthy();
});

test('keeps Codex switcher and add-account controls clickable when quota is unavailable', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));
  const quota = vi.spyOn(api.providers, 'codexQuota');
  quota.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  quota.mockResolvedValueOnce(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 80, resetsAt: null }] },
  }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: { activeSlot: null, activeEmail: null, accounts: [] },
  }));

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={vi.fn()}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );

  await act(async () => {});
  const details = screen.getByText('Codex 额度').closest('details');
  expect(details).toBeTruthy();
  expect(screen.getByText('Codex 额度暂不可用')).toBeTruthy();
  expect(screen.getByRole('button', { name: '添加账号' })).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '刷新额度' }));
  });
  expect(screen.getByText('Codex 额度').closest('summary')?.textContent).toContain('5 小时 · 剩余 80%');
});

test('shows 5-hour window, 7-day window, and reset card count together on the collapsed summary bar', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: {
      activeSlot: 'acc1',
      activeEmail: 'team@example.com',
      accounts: [
        { slot: 'acc1', email: 'team@example.com', plan: 'team', accountId: 'a1', authMode: 'chatgpt', active: true },
      ],
    },
  }));
  vi.spyOn(api.providers, 'codexQuota').mockResolvedValue(Response.json({
    success: true,
    data: {
      windows: [
        { durationMinutes: 10_080, remainingPercent: 46, resetsAt: 1_800_000_000 },
        { durationMinutes: 300, remainingPercent: 100, resetsAt: 1_799_000_000 },
      ],
      resetCards: { availableCount: 3, expirations: [] },
    },
  }));

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={vi.fn()}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );

  await act(async () => {});
  const summaryText = screen.getByText('Codex 额度').closest('summary')?.textContent ?? '';
  expect(summaryText).toContain('5 小时 · 剩余 100%');
  expect(summaryText).toContain('7 天 · 剩余 46%');
  expect(summaryText).toContain('重置卡 3 张');
  expect(summaryText.indexOf('5 小时')).toBeLessThan(summaryText.indexOf('7 天'));
});

test('reconnects active Codex session terminal when switching accounts from the sidebar', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'agyQuota').mockResolvedValue(Response.json({ success: true, data: { groups: [] } }));
  vi.spyOn(api.providers, 'codexQuota').mockResolvedValue(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 300, remainingPercent: 50, resetsAt: null }] },
  }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: {
      activeSlot: 'acc1',
      activeEmail: 'team@example.com',
      accounts: [
        { slot: 'acc1', email: 'team@example.com', plan: 'team', accountId: 'a1', authMode: 'chatgpt', active: true },
        { slot: 'acc3', email: 'team@example.com', plan: 'plus', accountId: 'a3', authMode: 'chatgpt', active: false },
      ],
    },
  }));
  const switchTerminalSpy = vi.spyOn(api, 'switchTerminalAccount')
    .mockResolvedValueOnce(Response.json({
      success: false,
      error: { code: 'CODEX_ACCOUNT_TERMINAL_BUSY', message: 'busy' },
    }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({
      success: true,
      data: {
        activeSlot: 'acc3',
        activeEmail: 'team@example.com',
        accounts: [
          { slot: 'acc1', email: 'team@example.com', plan: 'team', accountId: 'a1', authMode: 'chatgpt', active: false },
          { slot: 'acc3', email: 'team@example.com', plan: 'plus', accountId: 'a3', authMode: 'chatgpt', active: true },
        ],
      },
    }));
  const reconnectedListener = vi.fn();
  window.addEventListener('cloudcli:codex-terminal-reconnected', reconnectedListener);

  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SidebarFooter
        selectedCodexSessionId="codex-session-42"
        updateAvailable={false}
        restartRequired={false}
        releaseInfo={null}
        latestVersion={null}
        currentVersion="1"
        onShowVersionModal={vi.fn()}
        onShowSettings={vi.fn()}
        onOpenWorkbench={vi.fn()}
        t={i18n.getFixedT('zh-CN', 'sidebar')}
      />
    </MemoryRouter>,
  );

  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByText('acc3').closest('button')!);
  });
  expect(switchTerminalSpy).toHaveBeenNthCalledWith(1, 'codex-session-42', 'acc3');
  const forceButton = screen.getByRole('button', { name: '强制重启终端并切换' });

  await act(async () => {
    fireEvent.click(forceButton);
  });
  expect(switchTerminalSpy).toHaveBeenNthCalledWith(2, 'codex-session-42', 'acc3', { force: true });
  expect(reconnectedListener).toHaveBeenCalledTimes(1);
  window.removeEventListener('cloudcli:codex-terminal-reconnected', reconnectedListener);
});
