import { open, stat } from 'node:fs/promises';

import { sessionsDb } from '@/modules/database/index.js';
import { isWorkspaceSessionVisible } from '@/shared/utils.js';
import { codexUsageEvents, formatDshGoTokenCount, formatDshGoUsage, type DshGoUsageEvent } from './dsh-go-usage-events.service.js';

const maximumRolloutBytes = 32 * 1024 * 1024;
const cache = new Map<string, { signature: string; events: DshGoUsageEvent[] }>();

async function readRollout(filePath: string, earliest?: number) {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > maximumRolloutBytes || (earliest && info.mtimeMs < earliest)) return undefined;
    const identity = `${info.dev}:${info.ino}`;
    const signature = `${identity}:${info.size}:${info.mtimeMs}`;
    const known = cache.get(filePath);
    if (known?.signature === signature) return { identity, events: known.events };
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const events = codexUsageEvents(buffer.toString('utf8', 0, bytesRead).split('\n'));
      if (cache.size >= 512) cache.delete(cache.keys().next().value!);
      cache.set(filePath, { signature, events });
      return { identity, events };
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

function total(events: readonly DshGoUsageEvent[]) {
  return events.reduce((sum, event) => {
    const u = event.data.usage;
    return sum + u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.outputTokens;
  }, 0);
}

function dayBoundaries() {
  const date = new Date();
  return Array.from({ length: 8 }, (_, index) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + index - 6));
}

async function aggregateUsage() {
  const dates = dayBoundaries();
  const buckets = dates.slice(0, 7).map((): DshGoUsageEvent[] => []);
  const paths = new Set([...sessionsDb.getAllSessions(), ...sessionsDb.getArchivedSessions()]
    .flatMap(session => session.provider === 'codex' && session.jsonl_path ? [session.jsonl_path] : []));
  const seen = new Set<string>();
  const models = new Map<string, number>();
  const indexed = [...paths];
  for (let index = 0; index < indexed.length; index += 8) {
    const batch = await Promise.all(indexed.slice(index, index + 8).map(file => readRollout(file, dates[0].getTime())));
    for (const row of batch) {
      if (!row || seen.has(row.identity)) continue;
      seen.add(row.identity);
      for (const event of row.events) {
        const day = buckets.findIndex((_, day) => event.time >= dates[day].getTime() && event.time < dates[day + 1].getTime());
        if (day < 0) continue;
        buckets[day].push(event);
        const model = event.data.message.source.model;
        if (day === 6 && model) models.set(model, (models.get(model) ?? 0) + total([event]));
      }
    }
  }
  return {
    today: formatDshGoUsage(buckets[6]),
    week: {
      labels: dates.slice(0, 7).map(date => `${date.getMonth() + 1}/${date.getDate()}`),
      values: buckets.map(total),
    },
    models: [...models].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([title, tokens]) => ({ title, trailing: formatDshGoTokenCount(tokens), icon: 'robot' })),
  };
}

let aggregate: { at: number; result: ReturnType<typeof aggregateUsage> } | undefined;

export async function readDshGoUsage(sessionId?: string) {
  if (!aggregate || Date.now() - aggregate.at >= 2500) aggregate = { at: Date.now(), result: aggregateUsage() };
  const session = sessionId ? sessionsDb.getSessionById(sessionId) : undefined;
  const rollout = session?.jsonl_path && session.provider === 'codex' && !session.isArchived &&
    isWorkspaceSessionVisible(session.provider, session.project_path, session.agent_id)
    ? await readRollout(session.jsonl_path) : undefined;
  return {
    ...await aggregate.result,
    session: rollout?.events.length ? formatDshGoUsage(rollout.events) : null,
  };
}

type UsageData = Awaited<ReturnType<typeof readDshGoUsage>>;

export function formatDshGoUsageStrip(data: UsageData, locale: string) {
  const english = locale.toLowerCase().startsWith('en');
  const today = `${english ? 'Today' : '今日'} ${data.today.total}`;
  return data.session ? `${english ? 'Chat' : '本对话'} ${data.session.total} · ${today}` : today;
}

export function formatDshGoUsageCopy(data: UsageData, locale: string) {
  const english = locale.toLowerCase().startsWith('en');
  const lines: string[] = [];
  const s = data.session;
  if (s) lines.push(english
    ? `This chat: ${s.total} tokens (Input ${s.input}, Cache reads ${s.cached}, Output ${s.output})`
    : `本对话: ${s.total} tokens (输入 ${s.input}，缓存读取 ${s.cached}，输出 ${s.output})`);
  lines.push(english ? `Today: ${data.today.total} tokens, Cache hits ${data.today.hit}`
    : `今日: ${data.today.total} tokens，缓存命中 ${data.today.hit}`);
  for (const model of data.models) lines.push(`- ${model.title}: ${model.trailing}`);
  return lines.join('\n');
}
