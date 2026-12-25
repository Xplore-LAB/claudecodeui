import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync, closeSync, constants, fstatSync, mkdirSync, openSync, readSync,
  renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import JSON5 from 'json5';
import { parseDocument } from 'yaml';

import type {
  AgentModelChannel, AgentModelChannelDraft, AgentModelChannelRequest, ConfigurableModelAgent,
  DeepSeekAgentModelRequest,
} from '@/shared/types.js';
import { AppError, readObjectRecord } from '@/shared/utils.js';

const AGENTS = ['claude', 'openclaw', 'dsh'] as const;
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com';
const CLAUDE_BASE_URL = `${DEEPSEEK_BASE_URL}/anthropic`;
const CLAW_PROVIDER = 'cloudcli-deepseek';
const DSH_CREDENTIAL = 'CLOUDCLI_DEEPSEEK_API_KEY';
const DSH_CHANNEL_CREDENTIAL = 'CLOUDCLI_MODEL_API_KEY';
const DSH_CHANNEL_ID = 'cloudcli-model';
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;

type ConfigPath = readonly string[];
type ConfigEdit = readonly [field: ConfigPath, value: unknown];
type ConfigFile = {
  path: string;
  format: 'json' | 'json5' | 'dsh-profile' | 'yaml';
  fields: readonly ConfigPath[];
  legacyFields?: readonly ConfigPath[];
};
type FileWrite = { file: string; before: Buffer | null; after: Buffer | null };
type Backup = { original: string | null; applied: string; previous: string | null; exact: string | null };
type AgentSetupError = 'not_installed' | 'config_invalid' | 'config_changed' | 'write_failed';
type Config = Record<string, unknown>;

const CLAUDE_FIELDS: ConfigPath[] = [
  ['model'], ['apiKeyHelper'],
  ...[
    'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  ].map((key) => ['env', key]),
];
const CLAW_MODEL = ['agents', 'defaults', 'model'] as const;
const CLAW_PROVIDER_CONFIG = ['models', 'providers', CLAW_PROVIDER] as const;
const CLAW_CATALOG = ['agents', 'defaults', 'models'] as const;
const MODELS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
const DSH_MODEL = ['agent-default-model', 'config', 'model'] as const;
const DSH_PROVIDER = ['agent-default-model', 'config', 'provider'] as const;
const DSH_KEY_PATH = ['refs', DSH_CREDENTIAL] as const;
const DSH_NATIVE_KEY = ['refs', 'DEEPSEEK_API_KEY'] as const;
const DSH_CHANNEL_KEY = ['refs', DSH_CHANNEL_CREDENTIAL] as const;
const DSH_CHANNEL_CONFIG = ['llm-pi-ai', 'config', 'providers', DSH_CHANNEL_ID] as const;
const DSH_KEY_REF = ['llm-deepseek', 'config', 'apiKeyEnv'] as const;
const DSH_ENDPOINT = ['llm-deepseek', 'config', 'baseURL'] as const;
const DSH_LEGACY_FIELDS = [DSH_MODEL, DSH_PROVIDER, DSH_KEY_REF, DSH_ENDPOINT];
const CLAW_LEGACY_FIELDS = [CLAW_MODEL, CLAW_PROVIDER_CONFIG, ...MODELS.map((id) => [...CLAW_CATALOG, `${CLAW_PROVIDER}/${id}`])];

type Channel = Omit<AgentModelChannel, 'hasKey'> & { apiKey?: string };
type Connection = { protocol: 'messages' | 'chat'; url: string };
type ModelRequest = DeepSeekAgentModelRequest | AgentModelChannelRequest;
const PRESETS: Channel[] = [
  { id: 'deepseek-flash', provider: 'DeepSeek', name: 'DeepSeek Flash', model: 'deepseek-flash', chatUrl: DEEPSEEK_BASE_URL, messagesUrl: CLAUDE_BASE_URL },
  { id: 'deepseek-v4-pro', provider: 'DeepSeek', name: 'DeepSeek V4 Pro', model: 'deepseek-v4-pro', chatUrl: DEEPSEEK_BASE_URL, messagesUrl: CLAUDE_BASE_URL },
  { id: 'openai-gpt-5.6-sol', provider: 'OpenAI', name: 'GPT-5.6 Sol', model: 'gpt-5.6-sol', chatUrl: 'https://api.openai.com/v1' },
  { id: 'openai-gpt-5.4-mini', provider: 'OpenAI', name: 'GPT-5.4 mini', model: 'gpt-5.4-mini', chatUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic-sonnet-5-5', provider: 'Anthropic', name: 'Claude Sonnet 5.5', model: 'claude-sonnet-5-5', messagesUrl: 'https://api.anthropic.com' },
  { id: 'anthropic-opus-5-5', provider: 'Anthropic', name: 'Claude Opus 5.5', model: 'claude-opus-5-5', messagesUrl: 'https://api.anthropic.com' },
];

function isDirectDeepSeek(channel: Channel) {
  return channel.provider === 'DeepSeek';
}

function resolveConnection(channel: Channel, agent: ConfigurableModelAgent): Connection | undefined {
  if (agent !== 'claude' && !(agent === 'dsh' && isDirectDeepSeek(channel)) && channel.chatUrl) {
    return { protocol: 'chat', url: channel.chatUrl };
  }
  if (channel.messagesUrl) return { protocol: 'messages', url: channel.messagesUrl };
}

function normalizeUrl(value: string | undefined, protocol: Connection['protocol']) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
    const suffix = protocol === 'chat' ? /\/chat\/completions$/ : /\/v1(?:\/messages)?$/;
    return url.origin + url.pathname.replace(/\/+$/, '').replace(suffix, '');
  } catch {
    throw new AppError('Enter a valid HTTP or HTTPS API base URL.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
  }
}

class ConfigChangedError extends Error {}

function readPrivateFile(file: string, maxBytes = MAX_CONFIG_BYTES): Buffer | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  try {
    const metadata = fstatSync(fd);
    if (!metadata.isFile() || metadata.size > maxBytes) throw new Error('Invalid config file');
    const bytes = Buffer.alloc(metadata.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== metadata.size) throw new Error('Config changed during read');
    return bytes.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

function writePrivateFile(file: string, bytes: Buffer | null) {
  if (bytes === null) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(file), `.cloudcli-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function digest(bytes: Buffer | null) {
  return bytes && createHash('sha256').update(bytes).digest('hex');
}

function parseBackup(bytes: Buffer | null): Backup | null {
  if (!bytes) return null;
  const parsed = readObjectRecord(JSON.parse(bytes.toString('utf8')));
  const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (!parsed || (parsed.original !== null && typeof parsed.original !== 'string')
      || !isHash(parsed.applied) || (parsed.exact !== null && !isHash(parsed.exact))
      || (parsed.previous !== null && !isHash(parsed.previous))) throw new Error('Invalid recovery file');
  return { original: parsed.original, applied: parsed.applied, previous: parsed.previous, exact: parsed.exact };
}

function originalContents(backup: Backup): Buffer | null {
  return backup.original === null ? null : Buffer.from(backup.original, 'base64');
}

function configText(bytes: Buffer | null) {
  const encoding = bytes?.[0] === 0xff && bytes?.[1] === 0xfe ? 'utf16le' : 'utf8';
  return bytes?.toString(encoding).replace(/^\uFEFF/, '').trim() ?? '';
}

function readField(config: Config, field: ConfigPath): unknown {
  return field.reduce<unknown>((parent, part) => {
    const mapping = readObjectRecord(parent);
    return mapping && Object.hasOwn(mapping, part) ? mapping[part] : undefined;
  }, config);
}

function editObject(root: Config, changes: ConfigEdit[], original?: Config) {
  function edit(node: Config, before: unknown, [key, ...rest]: ConfigPath, value: unknown) {
    if (!rest.length) {
      if (value === undefined) delete node[key];
      else node[key] = value;
      return;
    }
    if (node[key] !== undefined && !readObjectRecord(node[key])) throw new Error('Invalid config field');
    const child = { ...readObjectRecord(node[key]) };
    const previous = readObjectRecord(before)?.[key];
    edit(child, previous, rest, value);
    if (Object.keys(child).length || readObjectRecord(previous)) node[key] = child;
    else delete node[key];
  }
  const result = { ...root };
  for (const [field, value] of changes) edit(result, original ?? root, field, value);
  return result;
}

function yamlDocument(source: string) {
  // DSH profiles can contain YAML tags. Preserve the nodes without evaluating them.
  const doc = parseDocument(source, { logLevel: 'silent' });
  if (doc.errors.length) throw new Error('Invalid YAML config');
  return doc;
}

function parseConfig(file: ConfigFile, bytes: Buffer | null): Config {
  const source = configText(bytes);
  if (!source) return {};
  if (file.format === 'dsh-profile') {
    const entries: unknown = yamlDocument(source).toJS();
    if (!Array.isArray(entries)) throw new Error('Invalid DSH profile');
    const rows: Config = {};
    for (const id of new Set(file.fields.map(([id]) => id))) {
      const matches = entries.filter((entry) => readObjectRecord(entry)?.id === id);
      if (matches.length > 1) throw new Error('Duplicate DSH patch row');
      if (matches.length) rows[id] = matches[0];
    }
    return rows;
  }
  const data = file.format === 'yaml' ? yamlDocument(source).toJS()
    : file.format === 'json5' ? JSON5.parse(source) : JSON.parse(source);
  const record = readObjectRecord(data);
  if (!record) throw new Error('Invalid agent settings');
  if (file.format === 'yaml' && record.version !== 1) throw new Error('Unsupported DSH credentials format');
  return record;
}

function encodeConfig(file: ConfigFile, current: Buffer | null, config: Config, changes: ConfigEdit[], original?: Config) {
  if (file.format === 'json' || file.format === 'json5') {
    return Buffer.from(`${JSON.stringify(editObject(config, changes, original), null, 2)}\n`);
  }
  const source = configText(current);
  const doc = yamlDocument(source || (file.format === 'dsh-profile' ? '[]' : 'version: 1'));
  if (file.format === 'dsh-profile') {
    const updated = editObject(config, changes, original);
    for (const id of new Set(changes.map(([[id]]) => id))) {
      const rows = doc.toJS() as Config[];
      const index = rows.findIndex((row) => row?.id === id);
      if (index === -1) {
        doc.add({ id, ...readObjectRecord(updated[id]) });
        continue;
      }
      for (const [[, ...field], value] of changes.filter(([[rowId]]) => rowId === id)) {
        const address = [index, ...field];
        if (value === undefined) doc.deleteIn(address);
        else doc.setIn(address, value);
      }
      const row = readObjectRecord(updated[id]);
      if (!original?.[id] && !Object.keys(readObjectRecord(row?.config) ?? {}).length
          && Object.keys(row ?? {}).every((key) => key === 'id' || key === 'config')) doc.deleteIn([index]);
    }
  } else {
    for (const [field, value] of changes) {
      if (value === undefined) doc.deleteIn(field);
      else doc.setIn(field, value);
    }
  }
  return Buffer.from(doc.toString());
}

function settingsDigest(file: ConfigFile, config: Config, fields = file.fields) {
  // This also keeps existing Claude backups compatible with the previous release.
  const projection = file.format === 'json'
    ? [fields.slice(0, 2).map((field) => readField(config, field)),
       fields.slice(2).map((field) => readField(config, field))]
    : fields.map((field) => readField(config, field));
  return createHash('sha256').update(JSON.stringify(projection)).digest('hex');
}

function readSetup(file: ConfigFile) {
  const backupFile = `${file.path}.cloudcli-deepseek.json`;
  const current = readPrivateFile(file.path);
  const saved = readPrivateFile(backupFile, 3 * MAX_CONFIG_BYTES);
  const backup = parseBackup(saved);
  const config = parseConfig(file, current);
  const currentDigest = settingsDigest(file, config);
  const matches = (hash: string) => backup && (hash === backup.applied || hash === backup.previous);
  const legacy = !matches(currentDigest) && file.legacyFields && matches(settingsDigest(file, config, file.legacyFields));
  const restorable = current !== null && Boolean(matches(currentDigest) || legacy);
  const changed = !!backup && !restorable && digest(current) !== digest(originalContents(backup));
  return { file, backupFile, current, config, saved, backup, restorable, changed, legacy };
}

function prepareApply(setup: ReturnType<typeof readSetup>, changes: ConfigEdit[]): FileWrite[] {
  const { file, current, config, restorable, backup, backupFile, saved } = setup;
  const next = encodeConfig(file, current, config, changes);
  if (next.length > MAX_CONFIG_BYTES) throw new Error('Config exceeds size limit');
  const applied = settingsDigest(file, parseConfig(file, next));
  const previous = settingsDigest(file, config);
  if (restorable && applied === previous) return [];
  const snapshot: Backup = {
    original: restorable && backup ? backup.original : current?.toString('base64') ?? null,
    applied, previous: restorable ? settingsDigest(file, config, setup.legacy ? file.legacyFields : undefined) : null,
    exact: !restorable || digest(current) === backup?.exact ? digest(next) : null,
  };
  return [
    { file: backupFile, before: saved, after: Buffer.from(JSON.stringify(snapshot)) },
    { file: file.path, before: current, after: next },
  ];
}

function prepareRestore(setup: ReturnType<typeof readSetup>): FileWrite[] {
  const { file, config, current, backupFile, backup, saved } = setup;
  if (!setup.restorable || !backup) return [];
  const original = originalContents(backup);
  const initial = parseConfig(file, original);
  const changes: ConfigEdit[] = (setup.legacy ? file.legacyFields! : file.fields).map((field) => [field, readField(initial, field)]);
  return [
    { file: file.path, before: current, after: digest(current) === backup.exact
      ? original : encodeConfig(file, current, config, changes, initial) },
    { file: backupFile, before: saved, after: null },
  ];
}

function publish(writes: FileWrite[]) {
  for (const { file, before } of writes) {
    if (digest(readPrivateFile(file, 3 * MAX_CONFIG_BYTES)) !== digest(before)) throw new ConfigChangedError();
  }
  const committed: FileWrite[] = [];
  try {
    for (const write of writes) {
      if (digest(readPrivateFile(write.file, 3 * MAX_CONFIG_BYTES)) !== digest(write.before)) {
        throw new ConfigChangedError();
      }
      writePrivateFile(write.file, write.after);
      committed.push(write);
    }
  } catch (error) {
    for (const write of committed.reverse()) {
      if (digest(readPrivateFile(write.file, 3 * MAX_CONFIG_BYTES)) === digest(write.after)) {
        writePrivateFile(write.file, write.before);
      }
    }
    throw error;
  }
}

function claudeChanges(channel: Channel, connection: Connection, key: string, compact: unknown): ConfigEdit[] {
  const model = channel.model;
  const longModel = isDirectDeepSeek(channel) ? `${model}[1m]` : model;
  const deepSeek = isDirectDeepSeek(channel);
  const fields = [longModel, undefined, connection.url, connection.url, deepSeek ? key : undefined, deepSeek ? undefined : key,
    longModel, longModel, longModel, model, model, deepSeek ? '786432' : compact];
  return CLAUDE_FIELDS.map((field, index) => [field, fields[index]]);
}

function modelLimits(channel: Channel) {
  if (isDirectDeepSeek(channel)) return { contextWindow: 1_000_000, maxTokens: 384_000 };
  if (channel.model === 'gpt-5.4-mini' && channel.provider === 'OpenAI') {
    return { contextWindow: 400_000, maxTokens: 128_000 };
  }
  if (channel.provider === 'OpenAI' || channel.provider === 'Anthropic') {
    return { contextWindow: 1_000_000, maxTokens: 128_000 };
  }
  return { contextWindow: 32768, maxTokens: 4096 };
}

function clawChanges(config: Config, channel: Channel, connection: Connection, key: string): ConfigEdit[] {
  const primary = `${CLAW_PROVIDER}/${channel.model}`;
  const allowlist = readObjectRecord(readField(config, CLAW_CATALOG));
  const otherModels = Object.fromEntries(Object.entries(allowlist ?? {}).filter(([id]) => !id.startsWith(`${CLAW_PROVIDER}/`)));
  const api = connection.protocol === 'chat' ? 'openai-completions' : 'anthropic-messages';
  const openAI = channel.provider === 'OpenAI';
  return [
    [CLAW_PROVIDER_CONFIG, {
      baseUrl: connection.url,
      apiKey: key,
      api,
      models: [{ id: channel.model, name: channel.name, reasoning: Boolean(channel.provider),
        input: ['text'], ...modelLimits(channel),
        ...(api === 'openai-completions' && {
          compat: { supportsDeveloperRole: openAI, maxTokensField: openAI ? 'max_completion_tokens' : 'max_tokens' },
        }) }],
    }],
    [CLAW_MODEL, { ...readObjectRecord(readField(config, CLAW_MODEL)), primary }],
    [CLAW_CATALOG, allowlist
      ? (Object.keys(allowlist).length ? { ...otherModels, [primary]: {} } : {})
      : undefined],
  ];
}

function dshChanges(channel: Channel, connection: Connection, key: string): ConfigEdit[][] {
  if (isDirectDeepSeek(channel)) return [
    [[DSH_KEY_PATH, key]],
    [[DSH_MODEL, channel.model], [DSH_PROVIDER, 'deepseek-official'],
      [DSH_KEY_REF, DSH_CREDENTIAL], [DSH_ENDPOINT, connection.url]],
  ];
  const openAI = channel.provider === 'OpenAI';
  return [
    [[DSH_CHANNEL_KEY, key]],
    [[DSH_MODEL, channel.model], [DSH_PROVIDER, DSH_CHANNEL_ID], [DSH_CHANNEL_CONFIG, {
      displayName: channel.name,
      api: connection.protocol === 'chat' ? 'openai-completions' : 'anthropic-messages',
      apiKeyEnv: DSH_CHANNEL_CREDENTIAL,
      baseURL: connection.url,
      models: [{ id: channel.model, ...modelLimits(channel) }],
      ...(connection.protocol === 'chat' && { compat: {
        supportsDeveloperRole: openAI,
        maxTokensField: openAI ? 'max_completion_tokens' : 'max_tokens',
      } }),
    }]],
  ];
}

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

function normalizeModel(agent: ConfigurableModelAgent, value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return agent === 'openclaw' ? value.replace(new RegExp(`^${CLAW_PROVIDER}/`), '') : value.replace(/\[1m\]$/, '');
}

function validKey(value: unknown): string | undefined {
  return typeof value === 'string' && /^[!-~]{1,512}$/.test(value) ? value : undefined;
}

/** Used by Settings and its tests to configure native CLIs on the selected host. */
export function createAgentModelsService({ home = os.homedir(), env = process.env, hostname = os.hostname(), request = fetch } = {}) {
  const dshHome = env.DSH_HOME || path.join(home, '.dsh');
  const dshCredentials: ConfigFile = { path: path.join(dshHome, '.credentials.yaml'), format: 'yaml',
    fields: [DSH_KEY_PATH, DSH_CHANNEL_KEY], legacyFields: [DSH_KEY_PATH] };
  const channelFile = path.join(env.CLOUDCLI_CONFIG_DIR || path.join(home, '.cloudcli'), 'model-channels.json');
  const files: Record<ConfigurableModelAgent, ConfigFile[]> = {
    claude: [{ path: path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'settings.json'),
      format: 'json', fields: CLAUDE_FIELDS }],
    openclaw: [{ path: env.OPENCLAW_CONFIG_PATH || path.join(env.OPENCLAW_STATE_DIR || path.join(home, '.openclaw'), 'openclaw.json'),
      format: 'json5', fields: [CLAW_MODEL, CLAW_PROVIDER_CONFIG, CLAW_CATALOG], legacyFields: CLAW_LEGACY_FIELDS }],
    dsh: [dshCredentials, { path: path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
      format: 'dsh-profile', fields: [...DSH_LEGACY_FIELDS, DSH_CHANNEL_CONFIG], legacyFields: DSH_LEGACY_FIELDS }],
  };

  function installed(agent: ConfigurableModelAgent) {
    const command = (agent === 'claude' && env.CLAUDE_CLI_PATH) || agent;
    const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
    const searchPath = env[Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'];
    const candidates = path.isAbsolute(command)
      ? [command]
      : (searchPath ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command));
    return candidates.some((file) => extensions.some((extension) => isExecutable(file + extension)));
  }

  function storedKey() {
    const environment = validKey(env.DEEPSEEK_API_KEY?.trim());
    if (environment) return environment;
    const candidates = [
      [files.claude[0], ['env', 'ANTHROPIC_AUTH_TOKEN']],
      [files.openclaw[0], [...CLAW_PROVIDER_CONFIG, 'apiKey']],
      [dshCredentials, DSH_KEY_PATH],
    ] as const;
    for (const [file, field] of candidates) {
      try {
        const state = readSetup(file);
        const sameProvider = file === dshCredentials
          || (file === files.claude[0] && readField(state.config, ['env', 'ANTHROPIC_BASE_URL']) === CLAUDE_BASE_URL)
          || (file === files.openclaw[0] && readField(state.config, [...CLAW_PROVIDER_CONFIG, 'baseUrl']) === DEEPSEEK_BASE_URL);
        const key = sameProvider && state.restorable && validKey(readField(state.config, field));
        if (key) return key;
      } catch { /* Another configured Agent may still have a usable key. */ }
    }
    try {
      return validKey(readField(parseConfig(dshCredentials, readPrivateFile(dshCredentials.path)), DSH_NATIVE_KEY));
    } catch {
      return undefined;
    }
  }

  function library(): Channel[] {
    try {
      const saved = readPrivateFile(channelFile);
      if (!saved) return [];
      const value: unknown = JSON.parse(saved.toString('utf8'));
      if (!Array.isArray(value)) throw new Error('Invalid channel library');
      return value;
    } catch {
      throw new AppError('Cannot read the host model channels.', { code: 'MODEL_CHANNELS_UNREADABLE', statusCode: 500 });
    }
  }

  function writeLibrary(channels: Channel[]) {
    try {
      writePrivateFile(channelFile, Buffer.from(JSON.stringify(channels, null, 2)));
    } catch {
      throw new AppError('Cannot save the host model channels.', { code: 'MODEL_CHANNELS_UNWRITABLE', statusCode: 500 });
    }
  }

  function channelKey(channel: Channel, saved: Channel[]) {
    if (channel.apiKey) return channel.apiKey;
    if (!channel.provider) return undefined;
    const override = saved.find((entry) => entry.provider === channel.provider && entry.apiKey)?.apiKey;
    if (override) return override;
    if (isDirectDeepSeek(channel)) return storedKey();
    return validKey(channel.provider === 'OpenAI' ? env.OPENAI_API_KEY?.trim() : env.ANTHROPIC_API_KEY?.trim());
  }

  function publicChannels(channels: Channel[], saved: Channel[]): AgentModelChannel[] {
    return channels.map(({ apiKey, ...channel }) => ({ ...channel, hasKey: !!channelKey({ ...channel, apiKey }, saved) }));
  }

  function listChannels() {
    const channels = library();
    return { channels: publicChannels(channels, channels), presets: publicChannels(PRESETS, channels) };
  }

  function saveChannel(draft: AgentModelChannelDraft) {
    const saved = library();
    const index = draft.id ? saved.findIndex(({ id }) => id === draft.id) : -1;
    if ((draft.id && index === -1) || (!draft.id && saved.length >= 100)) {
      throw new AppError('Channel no longer exists or the library is full.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
    }
    const previous = saved[index];
    const preset = draft.presetId && PRESETS.find(({ id }) => id === draft.presetId);
    if (draft.presetId && !preset) {
      throw new AppError('Select a supported model preset.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
    }
    const channel: Channel = {
      id: previous?.id ?? randomUUID(),
      name: draft.name,
      model: preset ? preset.model : draft.model,
      provider: preset ? preset.provider : undefined,
      presetId: preset ? preset.id : undefined,
      chatUrl: preset ? preset.chatUrl : normalizeUrl(draft.chatUrl, 'chat'),
      messagesUrl: preset ? preset.messagesUrl : normalizeUrl(draft.messagesUrl, 'messages'),
    };
    if (!channel.chatUrl && !channel.messagesUrl) {
      throw new AppError('Enter at least one API base URL.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
    }
    if (previous && !draft.apiKey
        && (previous.chatUrl !== channel.chatUrl || previous.messagesUrl !== channel.messagesUrl)) {
      throw new AppError('Enter a key for the new API URL.', { code: 'MODEL_CHANNEL_NEW_KEY_REQUIRED', statusCode: 400 });
    }
    channel.apiKey = draft.apiKey || previous?.apiKey;
    if (!channelKey(channel, saved)) {
      throw new AppError('Enter an API key to save this channel.', { code: 'MODEL_CHANNEL_KEY_REQUIRED', statusCode: 400 });
    }
    if (previous) saved[index] = channel;
    else saved.push(channel);
    writeLibrary(saved);
    return { ...listChannels(), channelId: channel.id };
  }

  function resolveChannel(input: ModelRequest) {
    const saved = library();
    const id = 'channelId' in input ? input.channelId : input.model;
    const channel = PRESETS.find((entry) => entry.id === id) ?? saved.find((entry) => entry.id === id);
    if (!channel) throw new AppError('Model channel not found.', { code: 'MODEL_CHANNEL_NOT_FOUND', statusCode: 404 });
    const key = input.apiKey || channelKey(channel, saved);
    if (!key) throw new AppError('Enter an API key for this channel.', { code: 'MODEL_CHANNEL_KEY_REQUIRED', statusCode: 400 });
    return { channel, key };
  }

  function status() {
    return {
      hostname,
      hasSavedKey: Boolean(storedKey()),
      agents: AGENTS.map((agent) => {
        const base = { agent, installed: installed(agent) };
        try {
          const states = files[agent].map(readSetup);
          const issue = states.some((state) => state.changed) ? 'config_changed' : null;
          const canRestore = !issue && states.some((state) => state.restorable);
          const modelPath = agent === 'claude' ? ['model'] : agent === 'openclaw' ? [...CLAW_MODEL, 'primary'] : DSH_MODEL;
          const model = states.every((state) => state.restorable)
          ? normalizeModel(agent, readField(states[states.length - 1].config, modelPath)) : null;
          return { ...base, model, canRestore, issue };
        } catch {
          return { ...base, model: null, canRestore: false, issue: 'config_invalid' };
        }
      }),
    };
  }

  function configure(agent: ConfigurableModelAgent, channel: Channel, key: string) {
    if (!installed(agent)) return 'not_installed';
    const connection = resolveConnection(channel, agent);
    if (!connection) return 'protocol_unavailable';
    let writes: FileWrite[];
    try {
      const states = files[agent].map(readSetup);
      if (states.some((state) => state.changed)) return 'config_changed';
      const claude = states[0];
      const compact = agent === 'claude' && readField(
        claude.restorable && claude.backup ? parseConfig(claude.file, originalContents(claude.backup)) : claude.config,
        ['env', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'],
      );
      const changes = agent === 'claude' ? [claudeChanges(channel, connection, key, compact)]
        : agent === 'openclaw' ? [clawChanges(states[0].config, channel, connection, key)]
          : dshChanges(channel, connection, key);
      writes = states.flatMap((state, index) => prepareApply(state, changes[index]));
    } catch {
      return 'config_invalid';
    }
    try {
      publish(writes);
      return null;
    } catch (error) {
      return error instanceof ConfigChangedError ? 'config_changed' : 'write_failed';
    }
  }

  return {
    status,
    listChannels,
    saveChannel,
    deleteChannel(id: string) {
      const channels = library();
      if (!channels.some((channel) => channel.id === id)) {
        throw new AppError('Model channel not found.', { code: 'MODEL_CHANNEL_NOT_FOUND', statusCode: 404 });
      }
      writeLibrary(channels.filter((channel) => channel.id !== id));
      return listChannels();
    },
    async test(input: ModelRequest) {
      const { channel, key } = resolveChannel(input);
      const results = await Promise.all(input.agents.map(async (agent) => {
        const connection = resolveConnection(channel, agent);
        if (!connection) return { agent, ok: false, error: 'protocol_unavailable' };
        const messages = connection.protocol === 'messages';
        const url = connection.url + (messages ? '/v1/messages' : '/chat/completions');
        try {
          const response = await request(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(messages && (agent !== 'claude' || !isDirectDeepSeek(channel))
                ? { 'x-api-key': key } : { Authorization: `Bearer ${key}` }),
              ...(messages && { 'anthropic-version': '2023-06-01' }),
            },
            body: JSON.stringify({
              model: channel.model,
              ...(!messages && channel.provider === 'OpenAI' ? { max_completion_tokens: 128 } : { max_tokens: 128 }),
              messages: [{ role: 'user', content: 'Reply OK.' }],
            }),
            redirect: 'error',
            signal: AbortSignal.timeout(15_000),
          });
          if (!response.ok) {
            await response.body?.cancel();
            return { agent, ok: false, error: 'upstream_http', httpStatus: response.status };
          }
          const result = readObjectRecord(await response.json());
          return typeof result?.model === 'string' && (messages ? result.type === 'message' : result.object === 'chat.completion')
            ? { agent, ok: true } : { agent, ok: false, error: 'upstream_response' };
        } catch {
          return { agent, ok: false, error: 'upstream_unreachable' };
        }
      }));
      return { results };
    },
    apply(input: ModelRequest) {
      const { channel, key } = resolveChannel(input);
      const results = input.agents.map((agent) => {
        const error = configure(agent, channel, key);
        return { agent, ok: error === null, ...(error && { error }) };
      });
      return { ...status(), results };
    },
    restore(agent: ConfigurableModelAgent) {
      let error: AgentSetupError | 'no_backup' | null = null;
      try {
        const states = files[agent].map(readSetup);
        if (states.some((state) => state.changed)) error = 'config_changed';
        else if (!states.some((state) => state.restorable)) error = 'no_backup';
        else publish(states.reverse().flatMap(prepareRestore));
      } catch (reason) {
        error = reason instanceof ConfigChangedError ? 'config_changed' : 'write_failed';
      }
      return { ...status(), results: [{ agent, ok: error === null, ...(error && { error }) }] };
    },
  };
}
