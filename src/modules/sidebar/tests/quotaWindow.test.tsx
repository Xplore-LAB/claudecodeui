import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';

import { i18n } from '@/modules/i18n';
import { QuotaWindowRow } from '@/modules/sidebar/QuotaWindowRow';

test('the estimate rounds up to a minute; reaching reset time never replenishes a quota locally', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces('sidebar');
  const checkedAt = Date.parse('2026-12-30T05:00:00Z');
  const bucket = { durationMinutes: 300, remainingPercent: 0, resetsAt: checkedAt / 1000 + 3602 };
  const { rerender, container } = render(<QuotaWindowRow bucket={bucket} checkedAt={checkedAt} />);
  expect(screen.getByText('还需 1 小时 1 分钟')).toBeTruthy();
  expect(container.querySelector('time')?.dateTime).toBe('2026-12-30T06:00:02.000Z');
  rerender(<QuotaWindowRow bucket={bucket} checkedAt={checkedAt + 3602_000} />);
  expect(screen.getByText('已到重置时间，等待更新')).toBeTruthy();
  expect(screen.getByText('剩余 0%')).toBeTruthy();
  expect(container.querySelector<HTMLElement>('[aria-hidden] > div')?.style.transform).toBe('scaleX(0)');
});

test('an unknown AGY reset shows just the provider window and remaining percentage', async () => {
  await i18n.changeLanguage('zh-CN');
  await i18n.loadNamespaces('sidebar');
  const bucket = { durationMinutes: null, remainingPercent: 94, resetsAt: null };
  const { container } = render(<QuotaWindowRow bucket={bucket} checkedAt={0} fallback="Daily" />);
  expect(container.textContent).toContain('Daily · 剩余 94%');
  expect(container.querySelector('time')).toBeNull();
});
