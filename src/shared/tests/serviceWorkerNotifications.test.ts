import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { afterEach, expect, test, vi } from 'vitest';

import { registerAppServiceWorker } from '@/shared/utils';

afterEach(() => vi.unstubAllGlobals());

test('service worker registration uses the deployment prefix for both script and scope', async () => {
  const register = vi.fn(async () => ({}));
  vi.stubGlobal('navigator', { serviceWorker: { register } });
  await registerAppServiceWorker('/cloudcli/');
  expect(register).toHaveBeenCalledWith('/cloudcli/sw.js', { scope: '/cloudcli/' });
  await registerAppServiceWorker('/');
  expect(register).toHaveBeenLastCalledWith('/sw.js', { scope: '/' });
});

function worker() {
  const handlers: Record<string, (event: any) => void> = {};
  const showNotification = vi.fn(async () => {});
  const openWindow = vi.fn(async () => {});
  const focusOther = vi.fn();
  const removeCache = vi.fn(async () => true);
  const self = { registration: { scope: 'https://example.test/cloudcli/', showNotification }, navigator: { language: 'zh-CN' },
    addEventListener: (name: string, handler: (event: any) => void) => { handlers[name] = handler; }, skipWaiting: vi.fn(),
    clients: { claim: async () => {}, matchAll: async () => [{ url: 'https://example.test/other-app/', focus: focusOther }], openWindow },
  };
  vm.runInNewContext(readFileSync(`${process.cwd()}/public/sw.js`, 'utf8'), { self, URL, Response,
    caches: { keys: async () => ['cloudcli:/cloudcli/:old', 'cloudcli:/other-app/:old', 'unrelated'], delete: removeCache },
  });
  const dispatch = async (name: string, input: Record<string, unknown>) => {
    let waiting: Promise<unknown> | undefined;
    handlers[name]({ ...input, waitUntil: (promise: Promise<unknown>) => { waiting = promise; } });
    await waiting;
  };
  return { handlers, dispatch, showNotification, openWindow, focusOther, removeCache };
}

test('push shows a named, localized reminder with icons inside the app prefix', async () => {
  const w = worker();
  await w.dispatch('push', { data: { json: () => ({ title: '论文实验', body: 'Claude: approval needed', data: { sessionName: '论文实验', sessionId: 's', code: 'permission.required', tag: 'permission:s' } }) } });
  expect(w.showNotification).toHaveBeenCalledWith('论文实验', expect.objectContaining({
    body: '需要你确认，请打开会话处理', icon: 'https://example.test/cloudcli/logo-256.png', tag: 'permission:s',
  }));
});

test('notification clicks open the prefixed conversation and do not focus a different app on the same origin', async () => {
  const w = worker();
  await w.dispatch('notificationclick', { notification: { close: vi.fn(), data: { sessionId: 'session/one' } } });
  expect(w.focusOther).not.toHaveBeenCalled();
  expect(w.openWindow).toHaveBeenCalledWith('https://example.test/cloudcli/session/session%2Fone');
  await w.dispatch('activate', {});
  expect(w.removeCache).toHaveBeenCalledTimes(1);
  expect(w.removeCache).toHaveBeenCalledWith('cloudcli:/cloudcli/:old');
});
