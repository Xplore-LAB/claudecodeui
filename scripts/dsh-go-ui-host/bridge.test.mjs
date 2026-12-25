import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./bridge.js', import.meta.url), 'utf8');

test('the native renderer accepts messages only from its own same-origin parent', async () => {
  const origin = 'https://cloudcli.example';
  const channel = 'cloudcli-dsh-go-v1';
  const messages = [];
  const receivedViews = [];
  const parent = {
    postMessage(message, targetOrigin) { messages.push([message.type, message.payload, targetOrigin]); },
  };
  let receive;
  const window = {
    location: { origin },
    parent,
    setTimeout,
    clearTimeout,
    addEventListener(type, listener) {
      assert.equal(type, 'message');
      receive = listener;
    },
  };
  vm.runInNewContext(source, { window });
  window.cloudcliDshSubscribe(json => receivedViews.push(JSON.parse(json)));
  const payload = { source: '{"type":"text","text":"hello"}' };
  const view = { source: parent, origin, data: { channel, type: 'view', payload } };
  receive({ ...view, origin: 'https://another.example' });
  receive({ ...view, source: {} });
  receive({ ...view, data: { ...view.data, channel: 'unknown' } });
  receive(view);
  window.cloudcliDshSignal('height', '180');
  assert.deepEqual(receivedViews, [payload]);
  assert.deepEqual(messages, [['ready', undefined, origin], ['height', 180, origin]]);
  const first = window.cloudcliDshReply('Selected');
  receive({ source: {}, origin, data: { channel, type: 'reply-result', requestId: 1, accepted: true } });
  receive({ source: parent, origin, data: { channel, type: 'reply-result', requestId: 1, accepted: false } });
  assert.equal(await first, false);
  const second = window.cloudcliDshReply('Confirmed');
  receive({ source: parent, origin, data: { channel, type: 'reply-result', requestId: 2, accepted: true } });
  assert.equal(await second, true);

  const action = { id: 'refresh', value: { row: 3 }, source: 'button', gestureAt: 123 };
  const plugin = window.cloudcliDshPluginAction(JSON.stringify(action));
  assert.equal(JSON.stringify(messages.at(-1)), JSON.stringify(['plugin-action', action, origin]));
  receive({ source: parent, origin, data: { channel, type: 'reply-result', requestId: 3, accepted: true } });
  receive({ source: {}, origin, data: { channel, type: 'plugin-action-result', requestId: 3, accepted: true } });
  receive({ source: parent, origin, data: { channel, type: 'plugin-action-result', requestId: 3, accepted: false } });
  assert.equal(await plugin, false);
});

test('bare-view normalization stays on the same-origin parent channel', () => {
  const origin = 'https://cloudcli.example';
  const messages = [];
  const parent = { postMessage: (message, target) => messages.push([message, target]) };
  let receive;
  const window = { parent, location: { origin }, addEventListener: (_, listener) => { receive = listener; } };
  vm.runInNewContext(source, { window });
  window.cloudcliDshInstallNormalizer(markdown => 'normalized: ' + markdown);
  const request = { origin, source: parent, data: {
    channel: 'cloudcli-dsh-go-v1', type: 'normalize', requestId: 9, payload: '{"type":"text"}',
  } };
  receive({ ...request, origin: 'https://elsewhere.example' });
  receive({ ...request, source: {} });
  receive({ ...request, data: { ...request.data, payload: 'x'.repeat(262145) } });
  assert.equal(messages.length, 0);
  receive(request);
  assert.equal(JSON.stringify(messages), JSON.stringify([[{
    channel: 'cloudcli-dsh-go-v1', type: 'normalized', requestId: 9, payload: 'normalized: {"type":"text"}',
  }, origin]]));
});
