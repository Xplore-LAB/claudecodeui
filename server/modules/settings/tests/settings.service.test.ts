import assert from 'node:assert/strict';
import test from 'node:test';

import { createSettingsService } from '../settings.service.js';

type Dependencies = Parameters<typeof createSettingsService>[0];

function dependencies(overrides: Partial<Dependencies> = {}): Dependencies {
  return {
    apiKeys: { list: () => [], create: () => ({}), remove: () => false, toggle: () => false },
    credentials: { list: () => [], create: () => ({}), remove: () => false, toggle: () => false },
    notifications: {
      getPreferences: () => undefined,
      updatePreferences: () => ({}),
      createEnabledEvent: () => ({}),
      notifyUser: () => undefined,
    },
    pushSubscriptions: { save: () => undefined, remove: () => undefined },
    getVapidPublicKey: () => null,
    ...overrides,
  };
}

test('listApiKeys redacts secret values through the service boundary', () => {
  const service = createSettingsService(dependencies({
    apiKeys: {
      list: () => [{ id: 1, api_key: '1234567890-secret' }],
      create: () => ({}), remove: () => false, toggle: () => false,
    },
  }));
  assert.equal(service.listApiKeys(1).apiKeys[0]?.api_key, '1234567890...');
});

test('subscribeToPush persists the subscription and enables Web Push', () => {
  const operations: string[] = [];
  const service = createSettingsService(dependencies({
    pushSubscriptions: {
      save: (_id, endpoint) => operations.push(`save:${endpoint}`),
      remove: () => undefined,
    },
    notifications: {
      getPreferences: () => ({ channels: { webPush: false } }),
      updatePreferences: () => { operations.push('preferences'); return {}; },
      createEnabledEvent: () => ({ code: 'push.enabled' }),
      notifyUser: () => { operations.push('notify'); },
    },
  }));

  service.subscribeToPush(1, {
    endpoint: 'https://push.example.test',
    keys: { p256dh: 'key', auth: 'auth' },
  });
  assert.deepEqual(operations, ['save:https://push.example.test', 'preferences', 'notify']);
});

test('unsubscribing one browser keeps the global push channel enabled while another browser is registered', () => {
  const updates: unknown[] = [];
  let count = 1;
  const service = createSettingsService(dependencies({
    pushSubscriptions: { save: () => {}, remove: () => {}, count: () => count },
    notifications: { getPreferences: () => ({ channels: { webPush: true } }), updatePreferences: (value, prefs) => { updates.push([value, prefs]); },
      createEnabledEvent: () => ({}), notifyUser: () => {}, },
  }));
  service.unsubscribeFromPush(1, 'https://push.test/one');
  assert.equal(updates.length, 0);
  count = 0;
  service.unsubscribeFromPush(1, 'https://push.test/two');
  assert.deepEqual(updates, [[1, { channels: { webPush: false } }]]);
});

test('saving notification settings from an older browser preserves the native channel unless it is explicitly changed', () => {
  const values: unknown[] = [];
  const service = createSettingsService(dependencies({ notifications: {
    getPreferences: () => ({ channels: { android: true, webPush: true } }),
    updatePreferences: (_id, prefs) => { values.push(prefs); return prefs; },
    createEnabledEvent: () => ({}), notifyUser: () => {},
  } }));
  service.updateNotificationPreferences(1, { channels: { webPush: false } });
  service.updateNotificationPreferences(1, { channels: { android: false } });
  assert.deepEqual(values, [{ channels: { android: true, webPush: false } }, { channels: { android: false, webPush: true } }]);
});
