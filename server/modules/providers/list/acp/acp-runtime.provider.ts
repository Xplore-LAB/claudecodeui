import { appendFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

import crossSpawn from 'cross-spawn';

import { sessionsDb } from '@/modules/database/index.js';
import { broadcastSessionUpserted, resolveConversationAgent } from '@/modules/websocket/index.js';
import type { IProviderRuntime, IProviderSessions } from '@/shared/interfaces.js';
import type {
  NormalizedMessage,
  ProviderCurrentActiveModel,
  ProviderModelOption,
  ProviderModelsDefinition,
  ProviderPermissionDecision,
} from '@/shared/types.js';
import { isImageAttachmentDescriptor, normalizeAttachmentDescriptors } from '@/shared/image-attachments.js';
import { createCompleteMessage, createNormalizedMessage, generateMessageId, readObjectRecord, sliceTailPage } from '@/shared/utils.js';

type RpcRecord = Record<string, unknown>;

/** One bounded stdio connection per turn. The Agent owns the resumable session. */
function openAcpConnection(agentId: string, command: string, args: string[], cwd: string, receive: (message: RpcRecord) => void) {
  const child = crossSpawn.spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  // Agent diagnostics may contain local configuration. Keep them out of the chat transport.
  let regionRejected = false;
  if (agentId === 'agy') {
    const rejection = 'agy: 拒绝启动：专用代理出口未通过预期地区（US 或 SG）核验。';
    let tail = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      const text = tail + chunk;
      regionRejected ||= text.includes(rejection);
      tail = text.slice(1 - rejection.length);
    });
  } else child.stderr.resume();
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();
  let nextId = 0;
  let closed = false;
  const fail = (reason: Error) => {
    closed = true;
    for (const request of pending.values()) request.reject(reason);
    pending.clear();
  };
  child.on('error', () => fail(new Error('Could not launch the conversation agent.')));
  child.stdin.on('error', () => fail(new Error('The conversation agent closed its connection.')));
  child.on('close', (code) => fail(new Error(code === 69 && regionRejected
    ? 'Antigravity 启动失败，专用代理未通过美国（US）或新加坡（SG）出口核验。请检查 AGY 专用代理。'
    : agentId === 'openclaw' ? 'OpenClaw 连接已关闭，请检查该服务器的 Gateway 是否正在运行并已授权。'
      : 'The conversation agent exited before replying.')));
  reader.on('line', (line) => {
    if (closed) return;
    let frame: RpcRecord | null;
    try { frame = readObjectRecord(JSON.parse(line)); } catch { return; }
    if (!frame || frame.jsonrpc !== '2.0') return;
    if (typeof frame.method === 'string') {
      try { receive(frame); } catch { fail(new Error('Could not record the agent response.')); }
      return;
    }
    const request = typeof frame.id === 'number' ? pending.get(frame.id) : undefined;
    if (!request) return;
    const error = readObjectRecord(frame.error);
    if (error) {
      if (error.code === -32000) {
        request.reject(new Error('请先在运行 CloudCLI 的服务器上登录 ' + agentId + '，再重试。'));
        return;
      }
      const message = typeof error.message === 'string' ? error.message.slice(0, 300) : '';
      const safeMessage = message.replace(/(?:Bearer\s+|(?:api[_ -]?key|token)[=: ]+)[^\s,;]+/gi, '[redacted]');
      request.reject(new Error(safeMessage || 'The conversation agent rejected the request.'));
    } else request.resolve(frame.result);
  });
  const send = (message: RpcRecord) => {
    if (!closed && child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  return {
    send,
    request(method: string, params: RpcRecord, timeout = 45_000): Promise<unknown> {
      if (closed) return Promise.reject(new Error('The conversation agent is disconnected.'));
      const id = ++nextId;
      let timer: ReturnType<typeof setTimeout>;
      const promise = new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error(`The agent timed out during ${method}.`)), timeout);
        send({ id, method, params });
      });
      return promise.finally(() => { clearTimeout(timer); pending.delete(id); });
    },
    close() {
      fail(new Error('The conversation agent connection ended.'));
      reader.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500);
        timer.unref();
      }
    },
  };
}

type ActiveTurn = { abort: () => void };
type PendingPermission = { message: NormalizedMessage; answer: (decision: ProviderPermissionDecision) => void };
type AcpToolCall = { id: string; update: RpcRecord };
const active = new Map<string, ActiveTurn>();
const permissions = new Map<string, PendingPermission>();

const ACP_MODELS_CACHE_MS = 5 * 60_000;
const ACP_MODELS_PROBE_TIMEOUT_MS = 30_000;
const ACP_EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const ACP_EFFORT_RANK = new Map<string, number>(ACP_EFFORT_ORDER.map((level, index) => [level, index]));
const ACP_EFFORT_LABEL_SUFFIX = /\s*\((none|minimal|low|medium|high|xhigh|extra\s+high|max|ultra)\)\s*$/i;
const ACP_EFFORT_VALUE_SUFFIX = /[-_:](none|minimal|low|medium|high|xhigh|max|ultra)$/i;

type FoldedAcpFamily = {
  baseValue: string;
  defaultEffort: string;
  variants: Map<string, string>;
};

type FoldedAcpCatalogState = {
  catalog: ProviderModelsDefinition;
  foldedFamilies: Map<string, FoldedAcpFamily>;
  rawToFolded: Map<string, { model: string; effort: string }>;
};

// Model identifiers and reasoning variants are private to each conversation adapter.
const acpCatalogs = new Map<string, FoldedAcpCatalogState & { expiresAt: number }>();
const acpProbes = new Map<string, Promise<ProviderModelsDefinition>>();

type ExtractedAcpModels = {
  options: ProviderModelOption[];
  currentModelId: string;
};

function normalizeAcpEffortToken(raw: string): string | null {
  const compact = raw.trim().toLowerCase().replace(/\s+/g, '');
  const canonical = compact === 'extrahigh' ? 'xhigh' : compact;
  return ACP_EFFORT_RANK.has(canonical) ? canonical : null;
}

function slugifyAcpModelBase(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseAcpEffortVariant(option: ProviderModelOption): {
  groupKey: string;
  baseValue: string;
  baseLabel: string;
  effort: string;
} | null {
  const labelMatch = option.label.match(ACP_EFFORT_LABEL_SUFFIX);
  const valueMatch = option.value.match(ACP_EFFORT_VALUE_SUFFIX);
  const labelEffort = labelMatch ? normalizeAcpEffortToken(labelMatch[1]) : null;
  const valueEffort = valueMatch ? normalizeAcpEffortToken(valueMatch[1]) : null;
  const effort = labelEffort ?? valueEffort;
  if (!effort) return null;

  const baseLabel = labelMatch && labelMatch.index !== undefined
    ? option.label.slice(0, labelMatch.index).trim()
    : option.label.trim();
  if (!baseLabel) return null;

  const baseValue = valueMatch && valueMatch.index !== undefined && valueEffort === effort
    ? option.value.slice(0, valueMatch.index).trim()
    : slugifyAcpModelBase(baseLabel);
  if (!baseValue) return null;

  return {
    groupKey: labelMatch ? baseLabel.toLowerCase() : baseValue.toLowerCase(),
    baseValue,
    baseLabel,
    effort,
  };
}

function foldDiscoveredAcpModels(extracted: ExtractedAcpModels): FoldedAcpCatalogState {
  type FamilyDraft = {
    groupKey: string;
    baseValue: string;
    baseLabel: string;
    description?: string;
    entries: Array<{ raw: ProviderModelOption; effort: string }>;
  };

  const draftsByKey = new Map<string, FamilyDraft>();
  const items: Array<{ kind: 'single'; raw: ProviderModelOption } | { kind: 'family'; key: string }> = [];

  for (const raw of extracted.options) {
    const parsed = parseAcpEffortVariant(raw);
    if (!parsed) {
      items.push({ kind: 'single', raw });
      continue;
    }
    let draft = draftsByKey.get(parsed.groupKey);
    if (!draft) {
      draft = {
        groupKey: parsed.groupKey,
        baseValue: parsed.baseValue,
        baseLabel: parsed.baseLabel,
        description: raw.description,
        entries: [],
      };
      draftsByKey.set(parsed.groupKey, draft);
      items.push({ kind: 'family', key: parsed.groupKey });
    }
    draft.entries.push({ raw, effort: parsed.effort });
  }

  const options: ProviderModelOption[] = [];
  const foldedFamilies = new Map<string, FoldedAcpFamily>();
  const rawToFolded = new Map<string, { model: string; effort: string }>();
  const usedValues = new Set<string>();

  for (const item of items) {
    if (item.kind === 'single') {
      if (usedValues.has(item.raw.value)) continue;
      usedValues.add(item.raw.value);
      options.push(item.raw);
      continue;
    }
    const draft = draftsByKey.get(item.key);
    if (!draft) continue;

    const variants = new Map<string, string>();
    for (const entry of draft.entries) {
      if (!variants.has(entry.effort)) {
        variants.set(entry.effort, entry.raw.value);
      }
    }

    // Keep single-entry matches standalone so unrelated names (e.g. "qwen-max") are never split.
    if (variants.size < 2 || usedValues.has(draft.baseValue)) {
      for (const entry of draft.entries) {
        if (usedValues.has(entry.raw.value)) continue;
        usedValues.add(entry.raw.value);
        options.push(entry.raw);
      }
      continue;
    }

    const activeEntry = draft.entries.find((entry) => entry.raw.value === extracted.currentModelId);
    const firstEffort = draft.entries[0].effort;
    const defaultEffort = activeEntry?.effort
      ?? (firstEffort === 'low' && variants.has('medium') ? 'medium' : firstEffort);

    const sortedEffortValues = Array.from(variants.keys())
      .sort((a, b) => (ACP_EFFORT_RANK.get(a) ?? 99) - (ACP_EFFORT_RANK.get(b) ?? 99))
      .map((value) => ({ value }));

    usedValues.add(draft.baseValue);
    foldedFamilies.set(draft.baseValue, {
      baseValue: draft.baseValue,
      defaultEffort,
      variants,
    });
    for (const [effort, rawId] of variants.entries()) {
      rawToFolded.set(rawId, { model: draft.baseValue, effort });
    }
    options.push({
      value: draft.baseValue,
      label: draft.baseLabel,
      ...(draft.description ? { description: draft.description } : {}),
      effort: {
        default: defaultEffort,
        values: sortedEffortValues,
      },
    });
  }

  const foldedDefault = rawToFolded.get(extracted.currentModelId)?.model
    || (usedValues.has(extracted.currentModelId) ? extracted.currentModelId : options[0]?.value || '');

  return {
    catalog: {
      OPTIONS: options,
      DEFAULT: foldedDefault,
    },
    foldedFamilies,
    rawToFolded,
  };
}

function resolveNativeAcpModelId(
  requestedModel: string,
  requestedEffort: string,
  state?: FoldedAcpCatalogState,
): { nativeModelId: string; canonicalModel: string; canonicalEffort: string | null } {
  const normalizedModel = requestedModel.trim();
  const rawEffort = requestedEffort.trim().toLowerCase();
  const explicitEffort = rawEffort && rawEffort !== 'default' ? normalizeAcpEffortToken(rawEffort) : null;
  if (!normalizedModel) {
    return { nativeModelId: '', canonicalModel: '', canonicalEffort: explicitEffort };
  }

  const familyFromBase = state?.foldedFamilies.get(normalizedModel);
  if (familyFromBase) {
    const chosenEffort = (explicitEffort && familyFromBase.variants.has(explicitEffort)
      ? explicitEffort
      : familyFromBase.defaultEffort);
    const nativeModelId = familyFromBase.variants.get(chosenEffort)
      ?? familyFromBase.variants.values().next().value
      ?? normalizedModel;
    return {
      nativeModelId,
      canonicalModel: familyFromBase.baseValue,
      canonicalEffort: explicitEffort && familyFromBase.variants.has(explicitEffort) ? explicitEffort : null,
    };
  }

  const foldedFromRaw = state?.rawToFolded.get(normalizedModel);
  if (foldedFromRaw) {
    const family = state?.foldedFamilies.get(foldedFromRaw.model);
    if (family && explicitEffort && family.variants.has(explicitEffort)) {
      return {
        nativeModelId: family.variants.get(explicitEffort)!,
        canonicalModel: family.baseValue,
        canonicalEffort: explicitEffort,
      };
    }
    return {
      nativeModelId: normalizedModel,
      canonicalModel: foldedFromRaw.model,
      canonicalEffort: foldedFromRaw.effort,
    };
  }

  return { nativeModelId: normalizedModel, canonicalModel: normalizedModel, canonicalEffort: explicitEffort };
}

function readModelOptionsFromConfigOption(option: RpcRecord): ProviderModelOption[] {
  const rawOptions = Array.isArray(option.options) ? option.options : [];
  const results: ProviderModelOption[] = [];
  for (const item of rawOptions) {
    const entry = readObjectRecord(item);
    if (!entry) continue;
    if (Array.isArray(entry.options)) {
      const groupName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : undefined;
      for (const nested of entry.options) {
        const sub = readObjectRecord(nested);
        const value = typeof sub?.value === 'string' ? sub.value.trim() : '';
        if (!value) continue;
        const label = typeof sub?.name === 'string' && sub.name.trim() ? sub.name.trim() : value;
        const rawDesc = typeof sub?.description === 'string' && sub.description.trim() ? sub.description.trim() : undefined;
        const description = [groupName, rawDesc].filter(Boolean).join(' · ') || undefined;
        results.push({ value, label, ...(description ? { description } : {}) });
      }
      continue;
    }
    const value = typeof entry.value === 'string' ? entry.value.trim() : '';
    if (!value) continue;
    const label = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : value;
    const description = typeof entry.description === 'string' && entry.description.trim() ? entry.description.trim() : undefined;
    results.push({ value, label, ...(description ? { description } : {}) });
  }
  return results;
}

function extractAcpModelsFromSessionResult(result: RpcRecord | null): ExtractedAcpModels | null {
  if (!result) return null;
  const seen = new Set<string>();
  const options: ProviderModelOption[] = [];
  let currentModelId = '';

  const modelsState = readObjectRecord(result.models);
  if (modelsState) {
    if (typeof modelsState.currentModelId === 'string' && modelsState.currentModelId.trim()) {
      currentModelId = modelsState.currentModelId.trim();
    }
    const available = Array.isArray(modelsState.availableModels) ? modelsState.availableModels : [];
    for (const item of available) {
      const model = readObjectRecord(item);
      const value = typeof model?.modelId === 'string' ? model.modelId.trim()
        : typeof model?.id === 'string' ? model.id.trim() : '';
      if (!value || seen.has(value)) continue;
      seen.add(value);
      const label = typeof model?.name === 'string' && model.name.trim() ? model.name.trim() : value;
      const description = typeof model?.description === 'string' && model.description.trim() ? model.description.trim() : undefined;
      options.push({ value, label, ...(description ? { description } : {}) });
    }
  }

  const configOptions = Array.isArray(result.configOptions) ? result.configOptions : [];
  for (const rawConfig of configOptions) {
    const config = readObjectRecord(rawConfig);
    if (!config) continue;
    const isModelOption = config.id === 'model' || config.category === 'model';
    if (!isModelOption) continue;
    if (!currentModelId && typeof config.currentValue === 'string' && config.currentValue.trim()) {
      currentModelId = config.currentValue.trim();
    }
    if (options.length === 0) {
      for (const opt of readModelOptionsFromConfigOption(config)) {
        if (seen.has(opt.value)) continue;
        seen.add(opt.value);
        options.push(opt);
      }
    }
  }

  if (options.length === 0 && !currentModelId) return null;
  if (currentModelId && !seen.has(currentModelId)) {
    options.unshift({ value: currentModelId, label: currentModelId });
  }
  return { options, currentModelId: currentModelId || options[0]?.value || '' };
}

function recordDiscoveredAcpModels(agentId: string, extracted: ExtractedAcpModels | null) {
  if (!extracted?.options.length) return acpCatalogs.get(agentId);
  const entry = { ...foldDiscoveredAcpModels(extracted), expiresAt: Date.now() + ACP_MODELS_CACHE_MS };
  acpCatalogs.set(agentId, entry);
  return entry;
}

async function probeAcpSupportedModels(agent: NonNullable<ReturnType<typeof resolveConversationAgent>>): Promise<ProviderModelsDefinition> {
  const cwd = os.tmpdir();
  const connection = openAcpConnection(agent.id, agent.command, agent.args, cwd, () => {});
  let nativeId: string | null = null;
  let supportsClose = false;
  try {
    const hello = readObjectRecord(await connection.request(
      'initialize',
      { protocolVersion: 1, clientCapabilities: {} },
      ACP_MODELS_PROBE_TIMEOUT_MS,
    ));
    const capabilities = readObjectRecord(hello?.agentCapabilities);
    const sessionCaps = readObjectRecord(capabilities?.sessionCapabilities);
    supportsClose = Boolean(sessionCaps?.close);
    if (hello?.protocolVersion !== 1) return { OPTIONS: [], DEFAULT: '' };

    const created = readObjectRecord(await connection.request(
      'session/new',
      { cwd, mcpServers: [] },
      ACP_MODELS_PROBE_TIMEOUT_MS,
    ));
    if (typeof created?.sessionId === 'string' && created.sessionId) {
      nativeId = created.sessionId;
    }
    const extracted = extractAcpModelsFromSessionResult(created);
    recordDiscoveredAcpModels(agent.id, extracted);
    return acpCatalogs.get(agent.id)?.catalog ?? { OPTIONS: [], DEFAULT: '' };
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
    console.warn('[acp-models] Failed to discover ACP models:', reason);
    return acpCatalogs.get(agent.id)?.catalog ?? { OPTIONS: [], DEFAULT: '' };
  } finally {
    if (nativeId && supportsClose) {
      await connection.request('session/close', { sessionId: nativeId }, 2500).catch(() => {});
    }
    connection.close();
  }
}

// Legacy requests without a session may only inspect the original Antigravity integration.
function acpAgentForSession(sessionId?: string) {
  if (!sessionId) return 'agy';
  const session = sessionsDb.getSessionById(sessionId);
  return session?.provider === 'acp' && !session.isArchived ? session.agent_id : null;
}

/** Provides the model catalog for the agent bound to this session, sharing only same-agent probes. */
export async function getAcpSupportedModels(sessionId?: string): Promise<ProviderModelsDefinition> {
  const id = acpAgentForSession(sessionId);
  const agent = id && resolveConversationAgent(id);
  if (!agent) return { OPTIONS: [], DEFAULT: '' };
  const cached = acpCatalogs.get(agent.id);
  if (cached && cached.expiresAt > Date.now()) return cached.catalog;
  // A Gateway session is persistent. Only create one when the user sends a message.
  if (agent.id === 'openclaw') return cached?.catalog ?? { OPTIONS: [], DEFAULT: '' };
  const existing = acpProbes.get(agent.id);
  if (existing) return existing;
  const probe = probeAcpSupportedModels(agent).finally(() => acpProbes.delete(agent.id));
  acpProbes.set(agent.id, probe);
  return probe;
}

/** Reports the stored model or the active session's own agent default. */
export async function getAcpCurrentActiveModel(sessionId?: string): Promise<ProviderCurrentActiveModel> {
  const agentId = acpAgentForSession(sessionId);
  if (!agentId) return { model: '' };
  const saved = sessionId ? sessionsDb.getSessionById(sessionId)?.model?.trim() : '';
  if (saved) return { model: acpCatalogs.get(agentId)?.rawToFolded.get(saved)?.model ?? saved };
  return { model: (await getAcpSupportedModels(sessionId)).DEFAULT };
}

/** Used by ACP unit tests to isolate cached model discovery between runs. */
export function resetAcpModelsCache(): void {
  acpCatalogs.clear();
  acpProbes.clear();
}

function readToolOutput(update: RpcRecord, isShell: boolean): string | undefined {
  const rawOutput = update.rawOutput;
  if (typeof rawOutput === 'string') return rawOutput;
  const result = readObjectRecord(rawOutput);
  if (isShell && typeof result?.output === 'string') return result.output;
  if (isShell && (typeof result?.stdout === 'string' || typeof result?.stderr === 'string')) {
    return [result.stdout, result.stderr].filter((part): part is string => typeof part === 'string' && Boolean(part)).join('\n');
  }
  if (Array.isArray(update.content)) {
    const parts = update.content.flatMap((part) => {
      const block = readObjectRecord(part);
      const content = readObjectRecord(block?.content);
      return block?.type === 'content' && content?.type === 'text' && typeof content.text === 'string' ? [content.text] : [];
    });
    if (parts.length) return parts.join('\n');
  }
  if (rawOutput != null && !isShell) return JSON.stringify(rawOutput);
  return undefined;
}

function normalizeToolCall(call: AcpToolCall, sessionId: string): NormalizedMessage {
  const { id, update } = call;
  const input = readObjectRecord(update.rawInput);
  const command = [input?.CommandLine, input?.command, input?.cmd].find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  const isShell = update.kind === 'execute' && !!command;
  const title = typeof update.title === 'string' && update.title.trim() ? update.title : 'Tool';
  const rawOutput = readObjectRecord(update.rawOutput);
  const exitCode = rawOutput?.exit_code ?? rawOutput?.exitCode;
  const failed = update.status === 'failed' || (typeof exitCode === 'number' && exitCode !== 0);
  const finished = failed || update.status === 'completed';
  const status = failed ? 'failed' : update.status === 'completed' || update.status === 'in_progress' ? update.status : undefined;
  const output = readToolOutput(update, isShell);
  const exitNote = failed && typeof exitCode === 'number' ? `Exit code: ${exitCode}` : '';

  return createNormalizedMessage({
    id, sessionId, provider: 'acp', kind: 'tool_use', toolId: id,
    toolName: isShell ? 'Bash' : title,
    toolInput: isShell ? { command, description: typeof input?.toolSummary === 'string' ? input.toolSummary : title } : update.rawInput ?? {},
    status,
    ...(output !== undefined || finished ? {
      toolResult: { content: [exitNote, output].filter(Boolean).join('\n'), isError: failed },
    } : {}),
  });
}

/** Runs ACP v1 sessions through the same writer and approval flow as other chat providers. */
export const acpRuntime: IProviderRuntime = {
  async run(command, options, writer) {
    const sessionId = typeof options.sessionId === 'string' ? options.sessionId : '';
    const session = sessionsDb.getSessionById(sessionId);
    if (!session || session.provider !== 'acp' || session.isArchived || !session.project_path || !session.jsonl_path || !session.agent_id) {
      throw new Error('The conversation is unavailable.');
    }
    if (active.has(sessionId)) throw new Error('The conversation is finishing its previous turn.');
    const agent = resolveConversationAgent(session.agent_id);
    if (!agent) {
      writer.send(createNormalizedMessage({ kind: 'error', provider: 'acp', sessionId, content: 'The selected agent is unavailable on this server.' }));
      writer.send(createCompleteMessage({ provider: 'acp', sessionId, exitCode: 1 }));
      return;
    }

    const cwd = path.resolve(session.project_path);
    const transcriptPath = session.jsonl_path;
    const envelope = { provider: 'acp' as const, sessionId };
    let nativeId: string | null = null;
    let receivingPrompt = false;
    let aborted = false;
    let assistant = '';
    let thought = '';
    let thoughtId: string | undefined;
    let thoughtUpdateTimer: ReturnType<typeof setTimeout> | undefined;
    let exitCode = 1;
    let cancelledByAgent = false;
    let supportsClose = false;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    const prefix = `acp:${sessionId}:`;
    const toolCalls = new Map<string, AcpToolCall>();
    const planId = generateMessageId('acp_plan');
    const save = (message: NormalizedMessage) => appendFileSync(transcriptPath, JSON.stringify(message) + '\n', { encoding: 'utf8' });
    const rowTimestamps = new Map<string, string>();
    const publish = (message: NormalizedMessage) => {
      const previousTimestamp = rowTimestamps.get(message.id);
      const row = previousTimestamp ? { ...message, timestamp: previousTimestamp } : message;
      rowTimestamps.set(row.id, row.timestamp);
      // Persist operations as they arrive. A restart can end the request before finally runs.
      if (row.kind !== 'thinking' || row.status === 'completed') save(row);
      writer.send(row);
    };
    const flushAssistant = () => {
      if (!assistant) return;
      const row = createNormalizedMessage({ ...envelope, kind: 'text', role: 'assistant', content: assistant });
      save(row);
      assistant = '';
      writer.send(createNormalizedMessage({ ...envelope, kind: 'stream_end' }));
    };
    const publishThought = (status: 'in_progress' | 'completed') => {
      if (!thought.trim()) return;
      thoughtId ??= generateMessageId('acp_thinking');
      publish(createNormalizedMessage({ ...envelope, id: thoughtId, kind: 'thinking', content: thought, status }));
    };
    const appendThought = (chunk: string) => {
      thought += chunk;
      // Send the first visible text immediately, then coalesce later updates.
      if (!thoughtId) {
        publishThought('in_progress');
      } else if (!thoughtUpdateTimer) {
        thoughtUpdateTimer = setTimeout(() => {
          thoughtUpdateTimer = undefined;
          publishThought('in_progress');
        }, 100);
      }
    };
    const flushThought = () => {
      clearTimeout(thoughtUpdateTimer);
      thoughtUpdateTimer = undefined;
      if (thoughtId) publishThought('completed');
      thought = '';
      thoughtId = undefined;
    };
    const flushText = () => {
      flushAssistant();
      flushThought();
    };

    const receive = (message: RpcRecord) => {
      const params = readObjectRecord(message.params);
      const sameSession = params?.sessionId === nativeId && nativeId !== null;
      const id = typeof message.id === 'number' || typeof message.id === 'string' ? message.id : undefined;
      if (id !== undefined) {
        if (message.method === 'session/request_permission') {
          const answer = (choice?: string) => connection.send({ id, result: { outcome: choice
            ? { outcome: 'selected', optionId: choice } : { outcome: 'cancelled' } } });
          if (!receivingPrompt || aborted || !sameSession || !params) { answer(); return; }
          const choices = (Array.isArray(params.options) ? params.options : []).map(readObjectRecord);
          const option = (kind: string) => choices.find((item) => item?.kind === kind && typeof item.optionId === 'string')?.optionId;
          const tool = readObjectRecord(params.toolCall);
          const requestId = generateMessageId('permission');
          const event = createNormalizedMessage({ ...envelope, kind: 'permission_request', requestId,
            toolName: typeof tool?.title === 'string' ? tool.title : agent.label, input: tool?.rawInput ?? {} });
          permissions.set(requestId, { message: event, answer: ({ allow }) => answer(option(allow ? 'allow_once' : 'reject_once')) });
          writer.send(event);
        } else connection.send({ id, error: { code: -32601, message: 'Client method not supported' } });
        return;
      }
      // Load-capable ACP agents replay their old turns on session/load. The app
      // already has those records and begins collecting only on the new prompt.
      if (message.method !== 'session/update' || !receivingPrompt || aborted || !sameSession) return;
      const update = readObjectRecord(params?.update);
      if (!update) return;
      switch (update.sessionUpdate) {
        case 'agent_thought_chunk':
        case 'agent_message_chunk': {
          const content = readObjectRecord(update.content);
          if (content?.type !== 'text' || typeof content.text !== 'string') return;
          if (update.sessionUpdate === 'agent_thought_chunk') {
            flushAssistant();
            appendThought(content.text);
          } else {
            flushThought();
            assistant += content.text;
            writer.send(createNormalizedMessage({ ...envelope, kind: 'stream_delta', role: 'assistant', content: content.text }));
          }
          return;
        }
        case 'plan': {
          if (!Array.isArray(update.entries)) return;
          const todos = update.entries.flatMap((entry) => {
            const step = readObjectRecord(entry);
            if (typeof step?.content !== 'string' || !step.content.trim()) return [];
            const status = step.status === 'completed' || step.status === 'in_progress' ? step.status : 'pending';
            return [{ content: step.content, status }];
          });
          if (!rowTimestamps.has(planId)) {
            if (!todos.length) return;
            flushText();
          }
          publish(createNormalizedMessage({ ...envelope, id: planId, kind: 'tool_use', toolName: 'TodoWrite', toolId: planId, toolInput: { todos } }));
          return;
        }
        case 'tool_call':
        case 'tool_call_update': {
          if (typeof update.toolCallId !== 'string' || !update.toolCallId) return;
          const existing = toolCalls.get(update.toolCallId);
          if (!existing) flushText();
          const call: AcpToolCall = {
            id: existing?.id ?? generateMessageId('acp_tool'),
            update: { ...existing?.update, ...update },
          };
          toolCalls.set(update.toolCallId, call);
          publish(normalizeToolCall(call, sessionId));
          return;
        }
      }
    };
    const connection = openAcpConnection(agent.id, agent.command, agent.args, cwd, receive);
    active.set(sessionId, { abort: () => {
      if (aborted) return;
      aborted = true;
      if (nativeId) connection.send({ method: 'session/cancel', params: { sessionId: nativeId } });
      stopTimer = setTimeout(() => connection.close(), nativeId ? 1200 : 0);
    } });

    try {
      const hello = readObjectRecord(await connection.request('initialize', { protocolVersion: 1, clientCapabilities: {} }));
      if (aborted) return;
      const capabilities = readObjectRecord(hello?.agentCapabilities);
      const sessionCaps = readObjectRecord(capabilities?.sessionCapabilities);
      supportsClose = Boolean(sessionCaps?.close);
      // OpenClaw's load path recovers the Gateway key from its ledger across stdio processes.
      const canLoad = capabilities?.loadSession === true;
      const reload = canLoad && (agent.id === 'openclaw' || !sessionCaps?.resume)
        ? 'session/load' : sessionCaps?.resume ? 'session/resume' : null;
      if (hello?.protocolVersion !== 1 || !reload) throw new Error(agent.label + ' 需要支持 ACP v1 和会话恢复（session/load 或 session/resume），请检查 CLI 版本。');
      const setup = { cwd, mcpServers: [] };
      let sessionResult: RpcRecord | null = null;
      if (session.provider_session_id) {
        if (!session.provider_session_id.startsWith(prefix)) throw new Error('The saved agent session identifier is invalid.');
        nativeId = Buffer.from(session.provider_session_id.slice(prefix.length), 'base64url').toString('utf8');
        if (!nativeId) throw new Error('The saved agent session identifier is missing.');
        sessionResult = readObjectRecord(await connection.request(reload, { ...setup, sessionId: nativeId }));
      } else {
        const created = readObjectRecord(await connection.request('session/new', setup));
        if (typeof created?.sessionId !== 'string' || !created.sessionId || created.sessionId.length > 512) {
          throw new Error('The agent did not return a valid session identifier.');
        }
        sessionResult = created;
        nativeId = created.sessionId;
        sessionsDb.assignProviderSessionId(sessionId, prefix + Buffer.from(nativeId).toString('base64url'));
        if (command.trim() && session.custom_name === `${agent.label} · New conversation`) {
          sessionsDb.updateSessionCustomName(sessionId, Array.from(command.trim().replace(/\s+/g, ' ')).slice(0, 58).join(''));
        }
      }
      if (aborted) return;

      const discoveredModels = extractAcpModelsFromSessionResult(sessionResult);
      const catalogState = recordDiscoveredAcpModels(agent.id, discoveredModels);
      const requestedModel = typeof options.model === 'string' && options.model.trim()
        ? options.model.trim()
        : session.model?.trim() || '';
      const requestedEffort = typeof options.effort === 'string' && options.effort.trim()
        ? options.effort.trim()
        : session.effort?.trim() || '';
      const resolvedTarget = resolveNativeAcpModelId(requestedModel, requestedEffort, catalogState);
      const activeNativeModel = discoveredModels?.currentModelId || '';
      if (resolvedTarget.nativeModelId && resolvedTarget.nativeModelId !== activeNativeModel) {
        try {
          await connection.request(
            'session/set_model',
            { sessionId: nativeId, modelId: resolvedTarget.nativeModelId },
            15_000,
          );
          sessionsDb.setSessionModel(sessionId, resolvedTarget.canonicalModel);
        } catch {
          try {
            await connection.request(
              'session/set_config_option',
              { sessionId: nativeId, configId: 'model', value: resolvedTarget.nativeModelId },
              15_000,
            );
            sessionsDb.setSessionModel(sessionId, resolvedTarget.canonicalModel);
          } catch (setModelError) {
            const reason = setModelError instanceof Error ? setModelError.message.slice(0, 200) : 'unknown error';
            console.warn('[acp-models] Failed to switch session model:', reason);
          }
        }
      } else if (activeNativeModel) {
        const canonicalActive = catalogState?.rawToFolded.get(activeNativeModel)?.model ?? activeNativeModel;
        if (session.model !== canonicalActive) {
          sessionsDb.setSessionModel(sessionId, canonicalActive);
        }
      }
      const attachments = normalizeAttachmentDescriptors(options.attachments);
      const prompt = [
        ...(command ? [{ type: 'text', text: command }] : []),
        ...attachments.map((file) => ({ type: 'resource_link', name: file.name || path.basename(file.path), uri: pathToFileURL(file.path).href })),
      ];
      if (!prompt.length) throw new Error('The conversation prompt is empty.');
      save(createNormalizedMessage({ ...envelope, kind: 'text', role: 'user', content: command,
        images: attachments.filter(isImageAttachmentDescriptor), files: attachments.filter((file) => !isImageAttachmentDescriptor(file)) }));
      save(createNormalizedMessage({ ...envelope, kind: 'status', status: 'acp_turn_started' }));
      receivingPrompt = true;
      const result = readObjectRecord(await connection.request('session/prompt', { sessionId: nativeId, prompt }, 30 * 60_000));
      cancelledByAgent = result?.stopReason === 'cancelled';
      exitCode = cancelledByAgent ? 1 : 0;
    } catch (error) {
      if (!aborted) {
        const row = createNormalizedMessage({ ...envelope, kind: 'error', content: error instanceof Error ? error.message : 'Agent request failed.' });
        flushText();
        if (receivingPrompt) save(row);
        writer.send(row);
      }
    } finally {
      if (!aborted && nativeId && supportsClose) {
        await connection.request('session/close', { sessionId: nativeId }, 2500).catch(() => {});
      }
      try {
        flushText();
        if (receivingPrompt) {
          const status = aborted || cancelledByAgent ? 'acp_turn_interrupted'
            : exitCode === 0 ? 'acp_turn_completed' : 'acp_turn_failed';
          const row = createNormalizedMessage({ ...envelope, kind: 'status', status });
          save(row);
          writer.send(row);
        }
      } finally {
        clearTimeout(stopTimer);
        for (const [id, pending] of permissions) if (pending.message.sessionId === sessionId) permissions.delete(id);
        connection.close();
        active.delete(sessionId);
        sessionsDb.touchSession(sessionId);
        void broadcastSessionUpserted(sessionId).catch(() => {});
        if (!aborted) writer.send(createCompleteMessage({ ...envelope, exitCode }));
      }
    }
  },

  abort(sessionId) {
    const turn = active.get(sessionId);
    turn?.abort();
    return Boolean(turn);
  },
  permissions: {
    resolve(requestId, decision) {
      const pending = permissions.get(requestId);
      if (!pending) return;
      permissions.delete(requestId);
      pending.answer(decision);
    },
    listPending(sessionId) {
      return [...permissions.values()].flatMap(({ message }) => message.sessionId === sessionId ? [message] : []);
    },
  },
};

/** Reads the messages ACP produced in CloudCLI without replaying them through the native agent. */
export const acpSessions: IProviderSessions = {
  normalizeMessage(raw) {
    const record = readObjectRecord(raw);
    return record?.provider === 'acp' && typeof record.kind === 'string' ? [record as NormalizedMessage] : [];
  },
  async fetchHistory(sessionId, options = {}) {
    const limit = options.limit ?? null;
    const offset = Math.max(0, options.offset ?? 0);
    const file = sessionsDb.getSessionById(sessionId)?.jsonl_path;
    const rows = file ? readFileSync(file, 'utf8').split('\n').flatMap((line) => {
      if (!line) return [];
      try { return acpSessions.normalizeMessage(JSON.parse(line), sessionId); } catch { return []; }
    }) : [];
    // A checkpoint updates its original row without consuming another pagination slot.
    const messagesById = new Map<string, NormalizedMessage>();
    let lastTurnMarker: NormalizedMessage | undefined;
    for (const row of rows) {
      if (row.kind === 'status' && row.status?.startsWith('acp_turn_')) {
        lastTurnMarker = row;
        if (row.status === 'acp_turn_started') continue;
      }
      messagesById.set(row.id, row);
    }
    const messages = Array.from(messagesById.values());
    if (lastTurnMarker?.status === 'acp_turn_started' && !active.has(sessionId)) {
      // After an ungraceful exit only the start checkpoint survives.
      messages.push(createNormalizedMessage({ ...lastTurnMarker, id: `${lastTurnMarker.id}_interrupted`,
        timestamp: messages.at(-1)?.timestamp ?? lastTurnMarker.timestamp, status: 'acp_turn_interrupted' }));
    }
    const { page, hasMore } = sliceTailPage(messages, limit, offset);
    return { messages: page, total: messages.length, hasMore, offset, limit };
  },
};
