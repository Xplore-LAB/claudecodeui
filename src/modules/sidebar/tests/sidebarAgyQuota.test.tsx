import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import SidebarFooter from '@/modules/sidebar/SidebarFooter';
import { api } from '@/shared/api';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('AGY quota appears directly above Codex quota and refreshes while visible', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const codexQuota = vi.spyOn(api.providers, 'codexQuota');
  codexQuota.mockResolvedValue(Response.json({
    success: true,
    data: { windows: [{ durationMinutes: 10_080, remainingPercent: 75, resetsAt: null }] },
  }));

  const agyQuota = vi.spyOn(api.providers, 'agyQuota');
  const resetsAt = 1_797_351_261;
  agyQuota.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-5h', window: '5h', durationMinutes: 300, remainingPercent: 88, resetsAt: null },
            { id: 'gemini-weekly', window: 'weekly', durationMinutes: 10_080, remainingPercent: 8, resetsAt },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-5h', window: '5h', durationMinutes: 300, remainingPercent: 100, resetsAt: null },
          ],
        },
      ],
    },
  }));
  agyQuota.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  agyQuota.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      groups: [
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', window: 'weekly', durationMinutes: 10_080, remainingPercent: 96, resetsAt: null },
          ],
        },
      ],
    },
  }));

  const { unmount } = render(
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
  const agySummary = screen.getByText('AGY 额度').closest('details');
  const codexSummary = screen.getByText('Codex 额度').closest('details');
  expect(agySummary).toBeTruthy();
  expect(codexSummary).toBeTruthy();
  expect(agySummary?.nextElementSibling).toBe(codexSummary);
  expect(agySummary?.textContent).toContain('Gemini · 剩余 8%');
  expect(agySummary?.textContent).toContain('5 小时 · 剩余 88%');
  expect(agySummary?.textContent).toContain('7 天 · 剩余 8%');
  expect(agySummary?.querySelector('time')?.dateTime).toBe(new Date(resetsAt * 1000).toISOString());

  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(screen.getByText('AGY 额度暂不可用')).toBeTruthy();

  hidden.mockReturnValue(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(agyQuota).toHaveBeenCalledTimes(2);

  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(screen.getByText('Claude/GPT · 剩余 96%')).toBeTruthy();

  unmount();
  expect(agyQuota.mock.calls[2][0].aborted).toBe(true);
});

test('allows clicking unavailable AGY quota row to retry immediately', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces(['sidebar', 'common', 'settings']);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.spyOn(api.providers, 'codexQuota').mockResolvedValue(Response.json({ success: true, data: { windows: [] } }));
  vi.spyOn(api.providers, 'codexAccounts').mockResolvedValue(Response.json({
    success: true,
    data: { activeSlot: null, activeEmail: null, accounts: [] },
  }));
  const agyQuota = vi.spyOn(api.providers, 'agyQuota');
  agyQuota.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }));
  agyQuota.mockResolvedValueOnce(Response.json({
    success: true,
    data: {
      groups: [
        {
          name: 'Gemini Models',
          buckets: [{ id: 'g-5h', window: '5h', durationMinutes: 300, remainingPercent: 64, resetsAt: null }],
        },
      ],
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
  const retryButton = screen.getByRole('button', { name: 'AGY 额度暂不可用' });
  await act(async () => {
    fireEvent.click(retryButton);
  });
  expect(screen.getByText('AGY 额度').closest('summary')?.textContent).toContain('Gemini · 剩余 64%');
});
