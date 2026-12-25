import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  androidNotificationRequest, api, openAndroidServerPicker, reportAndroidRecentSession,
  supportsAndroidNotifications, supportsAndroidServerPicker,
} from '@/shared/api';

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

test('Android enrollment uses the existing current-endpoint route and an independent native channel', async () => {
  const fetch = vi.fn(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  await api.notifications.registerAndroid('android-device');
  expect(fetch).toHaveBeenCalledWith('/api/notifications/endpoints/current', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ channel: 'android', endpointId: 'android-device', label: 'Android', metadata: { platform: 'android' } }),
  }));
  await api.notifications.disableAndroid('phone/one');
  expect(fetch).toHaveBeenLastCalledWith('/api/notifications/endpoints/android/phone%2Fone', expect.objectContaining({ method: 'DELETE' }));
});

test('older APKs never open an unknown JavaScript prompt and native credentials stay inside the origin-checked bridge', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.3');
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue(JSON.stringify({ supported: true, enabled: true, permission: 'granted', deviceId: 'android-device' }));
  expect(supportsAndroidNotifications()).toBe(false);
  expect(() => androidNotificationRequest('start')).toThrow('0.4');
  expect(prompt).not.toHaveBeenCalled();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.4');
  androidNotificationRequest('start', { cursor: 42 });
  expect(prompt.mock.calls[0][0]).toBe('cloudcli:notifications');
  expect(JSON.parse(prompt.mock.calls[0][1] || '{}')).toMatchObject({ action: 'start', cursor: 42 });
});

test('the server picker is available from APK 0.5 and sends no profile or account data to the bridge', () => {
  const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.4');
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('opened');
  expect(supportsAndroidServerPicker()).toBe(false);
  expect(openAndroidServerPicker()).toBe(false);
  expect(prompt).not.toHaveBeenCalled();

  agent.mockReturnValue('CloudCLIAndroid/0.5');
  expect(supportsAndroidServerPicker()).toBe(true);
  expect(openAndroidServerPicker()).toBe(true);
  expect(prompt).toHaveBeenCalledWith('cloudcli:servers', '');
});

test('only supported Android builds receive a session title, which sign-out can clear', () => {
  const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.5.1');
  const prompt = vi.spyOn(window, 'prompt').mockReturnValue('');
  localStorage.setItem('auth-token', 'test-account-token');
  reportAndroidRecentSession('分析任务');
  expect(prompt).not.toHaveBeenCalled();

  agent.mockReturnValue('CloudCLIAndroid/0.6.0');
  reportAndroidRecentSession('分析任务');
  expect(prompt).toHaveBeenCalledWith('cloudcli:recent-session', JSON.stringify({ title: '分析任务' }));
  reportAndroidRecentSession(null);
  expect(prompt).toHaveBeenLastCalledWith('cloudcli:recent-session', JSON.stringify({ title: null }));
});
