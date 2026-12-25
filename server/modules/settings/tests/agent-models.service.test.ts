import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';

import { parseDocument } from 'yaml';

import { createAgentModelsService } from '../services/agent-models.service.js';

const KEY = 'sk-local-test-fixture';
const ORIGINAL = {
  claude: '{ "env": { "ANTHROPIC_API_KEY": "previous", "OTHER": "kept" }, "permissions": { "allow": [] } }\n',
  openclaw: '{ // existing fallbacks\n agents: { defaults: { model: { primary: "other/model", fallbacks: ["backup/model"] }, models: {"other/model": {}} } }, models: { providers: { other: { baseUrl: "https://example.invalid" } } } }\n',
  dsh: '- id: llm-pi-ai\n  config: {providers: {other: {baseURL: https://example.invalid}}}\n- id: agent-default-model\n  config: {provider: other, model: local}\n- id: unrelated\n  config: {raw: !!js "true"}\n',
  credentials: 'version: 1\nrefs:\n  DEEPSEEK_API_KEY: native-fixture-key\nrecords: {}\n',
  codex: '# out of scope\nmodel = "existing-model"\n',
};

function fixture(context: TestContext, request?: typeof fetch) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cloudcli-agent-models-'));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  for (const name of ['claude', 'openclaw', 'dsh', 'codex']) writeFileSync(path.join(bin, name), '', { mode: 0o700 });
  const files = {
    claude: path.join(home, '.claude/settings.json'),
    openclaw: path.join(home, '.openclaw/openclaw.json'),
    dsh: path.join(home, '.dsh/profiles/web/cordis.patch.yml'),
    credentials: path.join(home, '.dsh/.credentials.yaml'),
    codex: path.join(home, '.codex/config.toml'),
  };
  for (const name of Object.keys(files) as Array<keyof typeof files>) {
    mkdirSync(path.dirname(files[name]), { recursive: true });
    writeFileSync(files[name], ORIGINAL[name]);
  }
  const service = createAgentModelsService({ home, env: { PATH: bin }, hostname: 'fixture-host', request });
  return { service, files };
}

test('one key configures Claude Code, OpenClaw and DSH Web while preserving Codex', (context) => {
  const { service, files } = fixture(context);
  const result = service.apply({ agents: ['claude', 'openclaw', 'dsh'], model: 'deepseek-flash', apiKey: KEY });
  assert.deepEqual(result.results.map((item) => item.ok), [true, true, true]);
  assert.deepEqual(result.agents.map(({ agent, model }) => [agent, model]),
    [['claude', 'deepseek-flash'], ['openclaw', 'deepseek-flash'], ['dsh', 'deepseek-flash']]);
  assert.equal(result.hostname, 'fixture-host');
  assert.ok(!JSON.stringify(result).includes(KEY));

  const claude = JSON.parse(readFileSync(files.claude, 'utf8'));
  assert.equal(claude.env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.equal(claude.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(claude.env.ANTHROPIC_MODEL, 'deepseek-flash[1m]');
  assert.equal(claude.env.OTHER, 'kept');
  assert.deepEqual(claude.permissions, { allow: [] });

  const claw = JSON.parse(readFileSync(files.openclaw, 'utf8'));
  const provider = claw.models.providers['cloudcli-deepseek'];
  assert.equal(provider.api, 'openai-completions');
  assert.equal(provider.apiKey, KEY);
  assert.equal(claw.agents.defaults.model.primary, 'cloudcli-deepseek/deepseek-flash');
  assert.deepEqual(claw.agents.defaults.model.fallbacks, ['backup/model']);
  assert.deepEqual(claw.agents.defaults.models['cloudcli-deepseek/deepseek-flash'], {});
  assert.equal(claw.models.providers.other.baseUrl, 'https://example.invalid');

  const dsh = readFileSync(files.dsh, 'utf8');
  const rows = parseDocument(dsh, { logLevel: 'silent' }).toJS();
  assert.deepEqual(rows.find((row: { id: string }) => row.id === 'agent-default-model').config,
    { provider: 'deepseek-official', model: 'deepseek-flash' });
  assert.equal(rows.find((row: { id: string }) => row.id === 'llm-deepseek').config.apiKeyEnv, 'CLOUDCLI_DEEPSEEK_API_KEY');
  assert.ok(dsh.includes('!!js'));
  assert.ok(!dsh.includes(KEY));
  const credentials = parseDocument(readFileSync(files.credentials, 'utf8')).toJS();
  assert.equal(credentials.refs.CLOUDCLI_DEEPSEEK_API_KEY, KEY);
  assert.equal(credentials.refs.DEEPSEEK_API_KEY, 'native-fixture-key');
  assert.equal(statSync(files.credentials).mode & 0o777, 0o600);

  for (const agent of ['claude', 'openclaw', 'dsh'] as const) assert.equal(service.restore(agent).results[0]?.ok, true);
  for (const name of Object.keys(files) as Array<keyof typeof files>) {
    assert.equal(readFileSync(files[name], 'utf8'), ORIGINAL[name], name);
  }
});

test('DSH native credentials are reusable and restoration keeps unrelated settings', (context) => {
  const { service, files } = fixture(context);
  assert.equal(service.status().hasSavedKey, true);
  assert.equal(service.apply({ agents: ['dsh'], model: 'deepseek-flash' }).results[0]?.ok, true);
  writeFileSync(files.dsh, readFileSync(files.dsh, 'utf8') + '- id: native-agent\n  config: {enabled: true}\n');
  assert.equal(service.apply({ agents: ['dsh'], model: 'deepseek-v4-pro' }).results[0]?.ok, true);
  assert.equal(service.restore('dsh').results[0]?.ok, true);
  const restored = readFileSync(files.dsh, 'utf8');
  assert.ok(restored.includes('provider: other'));
  assert.ok(restored.includes('native-agent'));
  assert.ok(restored.includes('!!js'));
  assert.ok(!restored.includes('llm-deepseek'));
  assert.equal(readFileSync(files.credentials, 'utf8'), ORIGINAL.credentials);
});

test('a managed field edited outside CloudCLI blocks only that Agent', (context) => {
  const { service, files } = fixture(context);
  service.apply({ agents: ['openclaw'], model: 'deepseek-flash', apiKey: KEY });
  const edited = readFileSync(files.openclaw, 'utf8').replace('cloudcli-deepseek/deepseek-flash', 'other/modified');
  writeFileSync(files.openclaw, edited);
  const result = service.apply({ agents: ['claude', 'openclaw'], model: 'deepseek-v4-pro', apiKey: KEY });
  assert.deepEqual(result.results, [
    { agent: 'claude', ok: true }, { agent: 'openclaw', ok: false, error: 'config_changed' },
  ]);
  assert.equal(service.restore('openclaw').results[0]?.error, 'config_changed');
  assert.equal(readFileSync(files.openclaw, 'utf8'), edited);
});

test('tests each native API without writing config or echoing upstream errors', async (context) => {
  const seen: string[] = [];
  const { service, files } = fixture(context, async (request, init) => {
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-api-key') || headers.get('Authorization'), seen.length === 2 ? KEY : `Bearer ${KEY}`);
    assert.equal(init?.redirect, 'error');
    assert.equal(JSON.parse(String(init?.body)).model, 'deepseek-flash');
    seen.push(String(request));
    return String(request).endsWith('/messages')
      ? Response.json({ model: 'deepseek-flash', type: 'message' })
      : Response.json({ error: KEY }, { status: 401 });
  });
  const result = await service.test({ agents: ['claude', 'openclaw', 'dsh'], model: 'deepseek-flash', apiKey: KEY });
  assert.deepEqual(seen, [
    'https://api.deepseek.com/anthropic/v1/messages', 'https://api.deepseek.com/chat/completions',
    'https://api.deepseek.com/anthropic/v1/messages',
  ]);
  assert.deepEqual(result.results, [
    { agent: 'claude', ok: true }, { agent: 'openclaw', ok: false, error: 'upstream_http', httpStatus: 401 },
    { agent: 'dsh', ok: true },
  ]);
  assert.ok(!JSON.stringify(result).includes(KEY));
  for (const name of Object.keys(files) as Array<keyof typeof files>) assert.equal(readFileSync(files[name], 'utf8'), ORIGINAL[name]);
});

test('saved custom channels keep credentials private and only target supported Agents', async (context) => {
  const { service, files } = fixture(context, async (request, init) => {
    assert.equal(request, 'http://127.0.0.1:9000/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer ${KEY}`);
    assert.equal(JSON.parse(String(init?.body)).model, 'private/model-id');
    return Response.json({ model: 'private/model-id', object: 'chat.completion' });
  });
  const draft = {
    name: 'Local model', model: 'private/model-id', chatUrl: 'http://127.0.0.1:9000/v1/chat/completions',
  };
  const saved = service.saveChannel({ ...draft, apiKey: KEY });
  assert.equal(saved.channels[0]?.chatUrl, 'http://127.0.0.1:9000/v1');
  assert.equal(saved.channels[0]?.hasKey, true);
  assert.ok(!JSON.stringify(saved).includes(KEY));
  assert.throws(() => service.saveChannel({
    ...draft, id: saved.channelId, chatUrl: 'https://other.example/v1',
  }), { code: 'MODEL_CHANNEL_NEW_KEY_REQUIRED' });
  const input = { agents: ['claude', 'openclaw', 'dsh'] as const, channelId: saved.channelId };
  const applied = service.apply({ ...input, agents: [...input.agents] });
  assert.deepEqual(applied.results.map(({ ok }) => ok), [false, true, true]);
  assert.equal(applied.results[0]?.error, 'protocol_unavailable');
  assert.equal(applied.agents[1]?.model, 'private/model-id');
  assert.equal(readFileSync(files.claude, 'utf8'), ORIGINAL.claude);
  const claw = JSON.parse(readFileSync(files.openclaw, 'utf8'));
  assert.equal(claw.models.providers['cloudcli-deepseek'].apiKey, KEY);
  const dsh = parseDocument(readFileSync(files.dsh, 'utf8'), { logLevel: 'silent' }).toJS();
  assert.equal(dsh.find(({ id }: { id: string }) => id === 'agent-default-model').config.provider, 'cloudcli-model');
  assert.equal(dsh.find(({ id }: { id: string }) => id === 'llm-pi-ai').config.providers['cloudcli-model'].apiKeyEnv, 'CLOUDCLI_MODEL_API_KEY');

  const tested = await service.test({ ...input, agents: [...input.agents] });
  assert.deepEqual(tested.results.map(({ ok }) => ok), [false, true, true]);
  assert.equal(service.deleteChannel(saved.channelId).channels.length, 0);
  assert.equal(service.restore('openclaw').results[0]?.ok, true);
  assert.equal(service.restore('dsh').results[0]?.ok, true);
});

test('official model selections reuse credentials only within the same vendor', (context) => {
  const { service, files } = fixture(context);
  // A fresh OpenClaw config has no allowlist. Applying must leave that field absent.
  writeFileSync(files.openclaw, '{}');
  const saved = service.saveChannel({
    presetId: 'openai-gpt-5.4-mini', name: 'My OpenAI key', model: 'gpt-5.4-mini', apiKey: KEY,
  });
  assert.ok(saved.presets.find(({ id }) => id === 'openai-gpt-5.6-sol')?.hasKey);
  assert.equal(saved.presets.find(({ provider }) => provider === 'Anthropic')?.hasKey, false);
  assert.equal(saved.presets.find(({ provider }) => provider === 'DeepSeek')?.hasKey, true);
  assert.throws(() => service.apply({ agents: ['claude'], channelId: 'anthropic-sonnet-5-5' }), { code: 'MODEL_CHANNEL_KEY_REQUIRED' });
  const applied = service.apply({ agents: ['claude', 'openclaw', 'dsh'], channelId: 'anthropic-sonnet-5-5', apiKey: 'anthropic-fixture' });
  assert.deepEqual(applied.results.map(({ ok }) => ok), [true, true, true]);
  const claude = JSON.parse(readFileSync(files.claude, 'utf8'));
  assert.equal(claude.env.ANTHROPIC_API_KEY, 'anthropic-fixture');
  assert.equal(claude.env.ANTHROPIC_AUTH_TOKEN, undefined);
  const claw = JSON.parse(readFileSync(files.openclaw, 'utf8'));
  assert.equal(claw.models.providers['cloudcli-deepseek'].api, 'anthropic-messages');
  assert.equal(claw.agents.defaults.models, undefined);
});
