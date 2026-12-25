import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { AppError, readObjectRecord } from '@/shared/utils.js';

const execFileAsync = promisify(execFile);

type AgyQuotaBucket = {
  id: string;
  window: string;
  durationMinutes: number | null;
  remainingPercent: number;
  resetsAt: number | null;
};

type AgyQuotaGroup = {
  name: string;
  buckets: AgyQuotaBucket[];
};

type AgyQuota = {
  groups: AgyQuotaGroup[];
};

const QUOTA_CACHE_MS = 15_000;
const AGY_USAGE_TIMEOUT_MS = 45_000;
const AGY_USAGE_MAX_BUFFER = 256 * 1024;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;
const MAX_UNIX_SECONDS = 8.64e12;

let cachedQuota: { quota: AgyQuota; expiresAt: number } | undefined;
let pendingRead: Promise<AgyQuota> | undefined;

async function resolveAgyCommand(): Promise<string> {
  const configured = process.env.AGY_COMMAND?.trim();
  if (configured) return configured;

  try {
    const raw = await readFile(path.join(os.homedir(), '.cloudcli', 'workspace-agents.json'), 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const agyEntry = parsed
        .map((item) => readObjectRecord(item))
        .find((entry) => entry?.id === 'agy' && typeof entry.command === 'string' && entry.command.trim());
      if (agyEntry && typeof agyEntry.command === 'string') {
        return agyEntry.command.trim();
      }
    }
  } catch {
    // Fall through to standard ~/.local/bin/agy and PATH lookup.
  }

  const userLocalBin = path.join(os.homedir(), '.local', 'bin', 'agy');
  try {
    await access(userLocalBin, fsConstants.X_OK);
    return userLocalBin;
  } catch {
    return 'agy';
  }
}

function parseWindowDurationMinutes(window: string): number | null {
  const normalized = window.trim().toLowerCase();
  if (normalized === 'weekly' || normalized === 'week') return MINUTES_PER_WEEK;
  const hoursMatch = /^(\d+)h$/.exec(normalized);
  if (hoursMatch) return Number(hoursMatch[1]) * MINUTES_PER_HOUR;
  const daysMatch = /^(\d+)d$/.exec(normalized);
  if (daysMatch) return Number(daysMatch[1]) * MINUTES_PER_DAY;
  const minutesMatch = /^(\d+)m$/.exec(normalized);
  if (minutesMatch) return Number(minutesMatch[1]);
  return null;
}

function parseResetUnixSeconds(resetTime: unknown): number | null {
  if (typeof resetTime !== 'string' || !resetTime.trim()) return null;
  const parsedMs = Date.parse(resetTime);
  // AGY reports Unix epoch (1970-01-01T00:00:00Z) for unused 5h buckets that have no active reset timer.
  if (!Number.isFinite(parsedMs) || parsedMs <= 0) return null;
  const seconds = Math.floor(parsedMs / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= MAX_UNIX_SECONDS ? seconds : null;
}

function parseUsagePayload(raw: unknown): AgyQuota {
  const root = readObjectRecord(raw);
  const command = readObjectRecord(root?.command);
  const data = readObjectRecord(command?.data);
  const rawGroups = Array.isArray(data?.groups) ? data.groups : null;
  if (!rawGroups) {
    throw new Error('Unexpected AGY usage response shape.');
  }

  const groups: AgyQuotaGroup[] = [];
  for (const item of rawGroups) {
    const group = readObjectRecord(item);
    const name = typeof group?.name === 'string' ? group.name.trim() : '';
    const rawBuckets = Array.isArray(group?.buckets) ? group.buckets : [];
    if (!name) continue;

    const buckets: AgyQuotaBucket[] = [];
    for (const rawBucket of rawBuckets) {
      const bucket = readObjectRecord(rawBucket);
      if (!bucket) continue;
      const fraction = bucket.remaining_fraction;
      if (typeof fraction !== 'number' || !Number.isFinite(fraction)) continue;
      const window = typeof bucket.window === 'string' ? bucket.window.trim() : '';
      const id = typeof bucket.id === 'string' && bucket.id.trim() ? bucket.id.trim() : `${name}-${window}`;
      buckets.push({
        id,
        window,
        durationMinutes: parseWindowDurationMinutes(window),
        remainingPercent: Math.min(100, Math.max(0, Math.round(fraction * 100))),
        resetsAt: parseResetUnixSeconds(bucket.reset_time),
      });
    }

    // Order shorter windows (e.g. 5h) ahead of weekly windows to match Codex quota layout.
    buckets.sort((a, b) => (a.durationMinutes ?? Infinity) - (b.durationMinutes ?? Infinity));
    if (buckets.length > 0) {
      groups.push({ name, buckets });
    }
  }

  return { groups };
}

function parseJsonFromStdout(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) throw new Error('Empty AGY usage output.');
  try {
    return JSON.parse(trimmed);
  } catch {
    const jsonLine = trimmed.split('\n').reverse().find((line) => line.trim().startsWith('{'));
    if (!jsonLine) throw new Error('No JSON object found in AGY usage output.');
    return JSON.parse(jsonLine);
  }
}

async function readRawUsageFromCli(): Promise<unknown> {
  const command = await resolveAgyCommand();
  const { stdout } = await execFileAsync(command, ['usage', '--json'], {
    timeout: AGY_USAGE_TIMEOUT_MS,
    maxBuffer: AGY_USAGE_MAX_BUFFER,
    windowsHide: true,
  });
  return parseJsonFromStdout(stdout);
}

/** Used by provider.routes to share one short-lived AGY quota read between browser clients. */
export const agyQuotaService = {
  readRawUsage: readRawUsageFromCli,

  async getQuota(): Promise<AgyQuota> {
    if (cachedQuota && cachedQuota.expiresAt > Date.now()) return cachedQuota.quota;
    pendingRead ??= this.readRawUsage()
      .then((raw) => {
        const quota = parseUsagePayload(raw);
        cachedQuota = { quota, expiresAt: Date.now() + QUOTA_CACHE_MS };
        return quota;
      })
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
        console.warn('[agy-quota] Failed to read AGY quota:', reason);
        throw new AppError('AGY quota is currently unavailable.', {
          code: 'AGY_QUOTA_UNAVAILABLE',
          statusCode: 503,
        });
      })
      .finally(() => { pendingRead = undefined; });
    return pendingRead;
  },
};
