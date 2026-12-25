import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { DeviceNotificationSync } from '@/modules/device-notifications/DeviceNotificationSync';

const mocks = vi.hoisted(() => ({
  auth: { user: null as null | { id: number }, token: null as string | null, isLoading: true },
  request: vi.fn(),
}));
vi.mock('@/modules/auth', () => ({ useAuth: () => mocks.auth }));
vi.mock('@/shared/api', () => ({ androidNotificationRequest: mocks.request, supportsAndroidNotifications: () => true }));

test('native receiver waits for auth, refreshes its account on login/focus and stops on logout', () => {
  const view = render(<DeviceNotificationSync />);
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.auth = { user: { id: 7 }, token: 'authenticated', isLoading: false };
  view.rerender(<DeviceNotificationSync />);
  expect(mocks.request).toHaveBeenLastCalledWith('sync', { accountId: '7' });
  fireEvent(window, new Event('focus'));
  expect(mocks.request).toHaveBeenLastCalledWith('sync', { accountId: '7' });
  mocks.auth = { user: null, token: null, isLoading: false };
  view.rerender(<DeviceNotificationSync />);
  expect(mocks.request).toHaveBeenLastCalledWith('stop', {});
});
