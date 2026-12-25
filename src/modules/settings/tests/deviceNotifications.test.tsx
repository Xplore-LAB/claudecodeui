import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useWebPush } from '@/modules/settings/hooks/useWebPush';

const mocks = vi.hoisted(() => ({ register: vi.fn(), vapid: vi.fn(), subscribeApi: vi.fn(), unsubscribeApi: vi.fn(), registerAndroid: vi.fn() }));
vi.mock('@/shared/utils', async (original) => ({ ...await original<Record<string, unknown>>(), registerAppServiceWorker: mocks.register }));
vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: { settings: { push: { vapidPublicKey: mocks.vapid, subscribe: mocks.subscribeApi, unsubscribe: mocks.unsubscribeApi } }, notifications: { registerAndroid: mocks.registerAndroid } },
}));
const success = (body: unknown = {}) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
let subscription: any;
let permission: NotificationPermission;
let requestPermission: ReturnType<typeof vi.fn>;
let registration: any;

beforeEach(() => {
  localStorage.clear(); subscription = null; permission = 'default';
  requestPermission = vi.fn(async () => permission);
  vi.stubGlobal('Notification', { get permission() { return permission; }, requestPermission });
  vi.stubGlobal('PushManager', function () {});
  registration = { active: {}, pushManager: { getSubscription: vi.fn(async () => subscription), subscribe: vi.fn(async () => {
    subscription = { endpoint: 'https://push.test/device', unsubscribe: vi.fn(async () => { subscription = null; return true; }), toJSON: () => ({ endpoint: 'https://push.test/device', keys: { auth: 'a', p256dh: 'p' } }) };
    return subscription;
  }) } };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve(registration) } });
  mocks.register.mockResolvedValue(registration);
  mocks.vapid.mockResolvedValue(success({ publicKey: 'AQID' }));
  mocks.subscribeApi.mockResolvedValue(success({ success: true }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

test('denying system permission never claims a device subscription or contacts the push API', async () => {
  const view = renderHook(() => useWebPush());
  await act(async () => { permission = 'denied'; expect(await view.result.current.subscribe()).toBe(false); });
  expect(view.result.current.permission).toBe('denied');
  expect(view.result.current.isSubscribed).toBe(false);
  expect(mocks.subscribeApi).not.toHaveBeenCalled();
});

test('subscription server errors stay visible and cannot mark notifications as enabled', async () => {
  const view = renderHook(() => useWebPush());
  await waitFor(() => expect(mocks.register).toHaveBeenCalled());
  mocks.subscribeApi.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Registration failed' }), { status: 500 }));
  await act(async () => { permission = 'granted'; expect(await view.result.current.subscribe()).toBe(false); });
  expect(view.result.current.error).toBe('Registration failed');
  expect(view.result.current.isSubscribed).toBe(false);
});

test('a successful browser subscription registers the actual endpoint with the authenticated server', async () => {
  const view = renderHook(() => useWebPush());
  await act(async () => { permission = 'granted'; expect(await view.result.current.subscribe()).toBe(true); });
  expect(view.result.current.isSubscribed).toBe(true);
  expect(mocks.subscribeApi).toHaveBeenCalledWith({ endpoint: 'https://push.test/device', keys: { auth: 'a', p256dh: 'p' } });
});

test('APK permission denial does not start a background receiver or register a device', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.4');
  const prompt = vi.spyOn(window, 'prompt').mockImplementation((_message, request) => {
    const action = JSON.parse(request || '{}').action;
    return JSON.stringify({ supported: true, enabled: false, deviceId: 'android-test', permission: action === 'permission' ? 'denied' : 'default' });
  });
  const view = renderHook(() => useWebPush());
  await act(async () => { expect(await view.result.current.subscribe()).toBe(false); });
  expect(view.result.current.isSubscribed).toBe(false);
  expect(mocks.registerAndroid).not.toHaveBeenCalled();
  expect(prompt.mock.calls.some(([, body]) => JSON.parse(body || '{}').action === 'start')).toBe(false);
});

test('APK enrollment starts the receiver at the server cursor so an immediate test notification is not lost', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('CloudCLIAndroid/0.4');
  const prompt = vi.spyOn(window, 'prompt').mockImplementation((_message, request) => {
    const action = JSON.parse(request || '{}').action;
    return JSON.stringify({ supported: true, enabled: action === 'start', deviceId: 'android-enroll', permission: 'granted' });
  });
  mocks.registerAndroid.mockResolvedValueOnce(success({ cursor: 12345 }));
  const view = renderHook(() => useWebPush());
  await act(async () => { expect(await view.result.current.subscribe()).toBe(true); });
  expect(mocks.registerAndroid).toHaveBeenCalledWith('android-enroll');
  expect(prompt.mock.calls.map(([, body]) => JSON.parse(body || '{}'))).toContainEqual(expect.objectContaining({ action: 'start', cursor: 12345 }));
  expect(view.result.current.isSubscribed).toBe(true);
});
