import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { promisify } from 'node:util';

import { appConfigDb, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { agentTerminalName, enableIdleMcp, chatRunRegistry, getAgentTerminalSubmission, manageCodexPane, readAgentTerminalModel } from '@/modules/websocket/index.js';
import { isWorkspaceSessionVisible, AppError } from '@/shared/utils.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { codexQueueCounts } from '@/modules/providers/list/codex/codex-terminal-queue.service.js';
import { readTerminalActivity } from '@/modules/providers/services/terminal-activity.service.js';
import { hasOnlyIdleHelpers, hostMemory, terminalMemory } from '@/modules/providers/services/host-memory.service.js';

const run = promisify(execFile);
const HOUR = 3600_000;
const operations = new Set<string>();
const visits = new Map<string, number>();
const attempted = new Map<string, number>();
const key = (id: string) => 'terminal-power:' + id;
const unavailable = () => new AppError('This terminal cannot safely change state.', {
  code: 'TERMINAL_PROTECTED', statusCode: 409, details: { delivery: 'not-started' },
});
type Row = NonNullable<ReturnType<typeof sessionsDb.getSessionById>>;
type Pane = { pid: number; attached: boolean; last: number; ready: boolean };
let interval: NodeJS.Timeout | undefined;
let initialScan: NodeJS.Timeout | undefined;

async function panes() {
  const result = new Map<string, Pane>();
  const format = '#{session_name} #{pane_pid} #{session_attached} #{session_activity} #{pane_current_command} #{cursor_x} #{window_panes} #{session_windows} #{pane_dead} #{pane_in_mode}';
  const { stdout } = await run('tmux', ['-L', 'cloudcli', 'list-panes', '-a', '-F', format], { timeout: 2200 })
    .catch((e: { stderr?: string; code?: string | number }) => {
      if (e.code === 'ENOENT' || /no server running|no sessions|No such file/.test(e.stderr ?? '')) return { stdout: '' };
      throw unavailable();
    });
  for (const line of stdout.trim().split('\n')) {
    const [name, pid, attached, last, command, x, single, windows, dead, mode] = line.split(' ');
    if (!/^agent-[a-f0-9]{24}$/.test(name) || !Number(pid)) continue;
    result.set(name, { pid: Number(pid), attached: attached !== '0', last: Number(last) * 1000,
      ready: command === 'codex' && x === '2' && single === '1' && windows === '1' && dead === '0' && mode === '0' });
  }
  return result;
}

function visible(row: Row) {
  return row.provider === 'codex' && !row.isArchived && row.project_path
    && isWorkspaceSessionVisible(row.provider, row.project_path, row.agent_id)
    && !projectsDb.getProjectPath(row.project_path)?.isArchived;
}

function hasWork(id: string) {
  return chatRunRegistry.isProcessing(id) || providerRegistry.listProviders().some(provider =>
    provider.runtime.listBackgroundWork?.().some(work => work.sessionId === id && work.tasks.length > 0));
}

async function inspect(row: Row, pane: Pane | undefined, policy: string | undefined, counts: Map<string, number> | undefined) {
  const id = row.session_id;
  const native = row.provider_session_id;
  const queued = native ? counts?.get(native) ?? 0 : 0;
  const keep = policy === 'keep';
  const sleeping = !pane && !!native && policy === 'sleep:' + native;
  const submitted = Math.max(Number(appConfigDb.get('terminal-submission:' + id)) || 0,
    getAgentTerminalSubmission(row.project_path!, 'codex', id) ?? 0);
  const activity = pane ? await readTerminalActivity({ provider: 'codex', jsonlPath: row.jsonl_path,
    terminalActive: true, submittedAt: submitted || null }) : null;
  const last = Math.max(pane?.last || 0, submitted, activity?.updatedAt ?? 0, visits.get(id) ?? 0,
    Date.parse(row.updated_at) || 0);
  const idle = Math.max(0, Date.now() - last);
  const state = activity?.state;
  const status = sleeping ? 'sleeping' : hasWork(id) || state === 'running' || state === 'awaiting' ? 'running'
    : state === 'action_required' ? 'approval' : queued ? 'queued'
      : !pane?.ready || !pane.last || pane.attached || !native || !counts || !row.jsonl_path
        || !activity?.updatedAt || !['completed', 'failed', 'interrupted'].includes(state ?? '') ? 'protected'
        : idle >= 2 * HOUR ? 'candidate' : 'idle';
  return { id, title: row.custom_name || row.recent_topic || '', queued, keep, status, idle,
    canSleep: !keep && (status === 'candidate' || status === 'idle') };
}

async function originalThread(file: string, native: string) {
  // Metadata lines may contain very large instructions. Only inspect the leading session identity.
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const first = buffer.subarray(0, bytesRead).toString().split('\n')[0];
    return /"type"\s*:\s*"session_meta"/.test(first) && first.match(/"payload"\s*:\s*\{[^{}]*?"id"\s*:\s*"([^"]+)"/)?.[1] === native;
  } finally { await handle.close(); }
}

async function change(id: string, action: 'sleep' | 'wake' | 'keep' | 'auto', automatic = false) {
  if (operations.has(id)) throw unavailable();
  operations.add(id);
  try {
    const row = sessionsDb.getSessionById(id);
    if (!row || !visible(row) || !row.project_path) throw unavailable();
    const policy = appConfigDb.terminalPolicies().get(id);
    const name = agentTerminalName(row.project_path, 'codex', id);
    const pane = (await panes()).get(name);
    if (action === 'keep' || action === 'auto') {
      if (!pane || (action === 'auto' && policy !== 'keep')) throw unavailable();
      appConfigDb.set(key(id), action);
      return;
    }
    const native = row.provider_session_id;
    const file = row.jsonl_path;
    if (!file || !native || !await originalThread(file, native).catch(() => false)) throw unavailable();
    const asleep = 'sleep:' + native;
    const sleep = action === 'sleep';
    if (!sleep && policy !== asleep) {
      if (pane) return;
      throw unavailable();
    }
    if (!sleep && pane) { appConfigDb.set(key(id), 'auto'); return; }
    if (sleep && (!pane || policy === 'keep')) throw unavailable();
    const modelKey = 'terminal-model:' + native;
    const model = sleep ? await readAgentTerminalModel(row.project_path, id) : undefined;
    const saved = appConfigDb.get(modelKey);
    const validate = async () => {
      const fresh = sessionsDb.getSessionById(id);
      if (!fresh || !visible(fresh) || fresh.project_path !== row.project_path || fresh.provider_session_id !== native
        || fresh.jsonl_path !== file || hasWork(id) || appConfigDb.terminalPolicies().get(id) !== policy) throw unavailable();
      if (!sleep) return;
      const current = (await panes()).get(name);
      if (!current || current.pid !== pane?.pid || !await hasOnlyIdleHelpers(current.pid, native)) throw unavailable();
      const info = await stat(file);
      const status = await inspect(fresh, current, policy, codexQueueCounts());
      if (!status.canSleep || (await stat(file)).mtimeMs !== info.mtimeMs || hasWork(id)) throw unavailable();
      if (automatic && (!interval || appConfigDb.get('terminal-auto-sleep') === 'off' || status.idle < 24 * HOUR ||
        Date.now() - Math.max(info.mtimeMs, visits.get(id) ?? 0) < 24 * HOUR)) throw unavailable();
      if (model) appConfigDb.set(modelKey, JSON.stringify(model));
      // Write ahead of EOF. Even if the web service restarts during exit, resume targets this same UUID.
      appConfigDb.set(key(id), asleep);
    };
    try {
      await manageCodexPane({ projectPath: row.project_path, sessionId: id, nativeId: native,
        sleepPid: sleep ? pane!.pid : undefined, validate, model: !sleep && saved ? JSON.parse(saved) : undefined });
    } catch (error) {
      if (sleep && (await panes()).get(name)?.pid === pane?.pid && appConfigDb.get(key(id)) === asleep) appConfigDb.set(key(id), 'auto');
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
    if (!sleep) {
      visits.set(id, Date.now());
      appConfigDb.set(key(id), 'auto');
    }
  } finally { operations.delete(id); }
}

async function list() {
  const live = await panes();
  const policies = appConfigDb.terminalPolicies();
  const counts = codexQueueCounts();
  const rows = [];
  for (const row of sessionsDb.getAllSessions()) {
    if (!row.project_path || row.provider !== 'codex') continue;
    const pane = live.get(agentTerminalName(row.project_path, 'codex', row.session_id));
    const policy = policies.get(row.session_id);
    if (!pane && !(policy?.startsWith('sleep:') && policy === 'sleep:' + row.provider_session_id)
      && !counts?.get(row.provider_session_id ?? '')) continue;
    if (!visible(row)) continue;
    rows.push({ row, pane, policy });
  }
  const entries = [];
  // Bound concurrent /proc reads as idle terminals may each have hundreds of descriptors.
  for (let i = 0; i < rows.length; i += 4) {
    entries.push(...await Promise.all(rows.slice(i, i + 4).map(async ({ row, pane, policy }) => {
      const status = await inspect(row, pane, policy, counts);
      if (status.canSleep && pane && row.provider_session_id &&
        !await hasOnlyIdleHelpers(pane.pid, row.provider_session_id)) {
        status.status = 'protected';
        status.canSleep = false;
      }
      return { ...status, pid: pane?.pid };
    })));
  }
  return entries;
}

let scanning = false;
async function scan() {
  if (scanning || appConfigDb.get('terminal-auto-sleep') === 'off') return;
  scanning = true;
  try {
    const now = Date.now();
    for (const [id, at] of attempted) if (now - at > HOUR) attempted.delete(id);
    for (const [id, at] of visits) if (now - at > 25 * HOUR) visits.delete(id);
    // At most one candidate per interval. Skip uncertain panes, never force-close them.
    const candidate = (await list()).filter(r => r.canSleep && r.idle >= 24 * HOUR && !attempted.has(r.id))
      .sort((a, b) => b.idle - a.idle)[0];
    if (!candidate) return;
    attempted.set(candidate.id, now);
    try {
      await change(candidate.id, 'sleep', true);
      console.info('[resources] Suspended one verified idle Codex terminal.');
    } catch { /* May have become busy or hold additional native writers. */ }
  } finally { scanning = false; }
}

/** Authenticated provider routes, session ownership checks and the server lifecycle use this service. */
export const terminalResources = {
  change,
  async snapshot() {
    const [memory, sessions] = await Promise.all([hostMemory(), list()]);
    const sizes = await terminalMemory(sessions.flatMap(row => row.pid ? [row.pid] : []));
    return { memory, auto: appConfigDb.get('terminal-auto-sleep') !== 'off', at: Date.now(),
      sessions: sessions.map(({ pid, ...row }) => ({ ...row, mib: pid ? sizes.get(pid) ?? null : 0 }))
        .sort((a, b) => (b.mib ?? 0) - (a.mib ?? 0)) };
  },
  setAutomatic(enabled: boolean) { appConfigDb.set('terminal-auto-sleep', enabled ? 'on' : 'off'); },
  visit(id: string) { if (interval) visits.set(id, Date.now()); },
  sleeping(row: Row) {
    return row.provider === 'codex' && !!row.provider_session_id && appConfigDb.get(key(row.session_id)) === 'sleep:' + row.provider_session_id;
  },
  guard(id: string) { if (operations.has(id)) throw unavailable(); },
  start() {
    if (interval || process.platform !== 'linux') return;
    enableIdleMcp(true);
    const tick = () => { void scan().catch(() => console.warn('[resources] Idle scan unavailable.')); };
    initialScan = setTimeout(tick, 60_000);
    initialScan.unref();
    interval = setInterval(tick, 300_000);
    interval.unref();
  },
  stop() {
    enableIdleMcp(false);
    clearTimeout(initialScan); initialScan = undefined;
    clearInterval(interval); interval = undefined;
  },
};
