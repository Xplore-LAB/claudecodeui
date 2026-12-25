// Notifications and assets stay inside this installation, including /cloudcli/.
const APP_SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = `cloudcli:${APP_SCOPE.pathname}:`;
const CACHE_NAME = `${CACHE_PREFIX}v4`;
const assetUrl = (name) => new URL(name, APP_SCOPE).href;
const CLOUDCLI_ASSETS = new URL('assets/', APP_SCOPE).pathname;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll([assetUrl('manifest.json')])));
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name)))),
    self.clients.claim(),
  ]));
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || !url.href.startsWith(APP_SCOPE.href)
    || url.pathname.includes('/api/') || url.pathname.includes('/ws')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => new Response('<h1>Offline</h1><p>Please check your connection.</p>', { headers: { 'Content-Type': 'text/html' } })));
  } else if (url.pathname.startsWith(CLOUDCLI_ASSETS)) {
    event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)));
      }
      return response;
    })));
  }
});
function notificationText(payload) {
  const chinese = (self.navigator.language || '').startsWith('zh');
  const name = payload.data?.sessionName || payload.title || 'CloudCLI';
  const labels = chinese ? {
    'run.stopped': payload.body?.includes('Task completed') ? '任务已完成' : '任务已结束',
    'run.failed': '任务执行失败，请查看会话',
    'permission.required': '需要你确认，请打开会话处理',
    'run.background_completed': '后台任务已完成',
    'notification.test': '测试通知：任务提醒已开启',
    'push.enabled': '系统通知已开启',
  } : {};
  return { title: name, body: labels[payload.data?.code] || payload.body || '' };
}
self.addEventListener('push', (event) => {
  if (!event.data) return;
  let payload;
  try { payload = event.data.json(); }
  catch { payload = { title: 'CloudCLI', body: event.data.text() }; }
  const text = notificationText(payload);
  event.waitUntil(self.registration.showNotification(text.title, {
    body: text.body,
    icon: assetUrl('logo-256.png'), badge: assetUrl('logo-128.png'), data: payload.data || {},
    tag: payload.data?.tag || 'cloudcli', renotify: true,
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const sessionId = event.notification.data?.sessionId;
  const target = new URL(sessionId ? `session/${encodeURIComponent(sessionId)}` : '', APP_SCOPE);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clients) => {
    const client = clients.find((entry) => entry.url.startsWith(APP_SCOPE.href));
    if (client) {
      await client.focus();
      client.postMessage({ type: 'notification:navigate', sessionId: sessionId || null,
        provider: event.notification.data?.provider || null, urlPath: target.pathname });
    } else await self.clients.openWindow(target.href);
  }));
});
