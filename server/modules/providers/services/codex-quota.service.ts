import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import type { CodexQuotaWindow } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type Quota = {
  windows: CodexQuotaWindow[];
  resetCards?: { availableCount: number; expirations: (number | null)[] };
};

const QUOTA_CACHE_MS = 15_000;
let cacheGeneration = 0;
let cachedQuota: { quota: Quota; expiresAt: number } | undefined;
let pendingRead: Promise<Quota> | undefined;

async function readQuota(): Promise<Quota> {
  const limits = await codexAppServer.readAccountRateLimits();
  // The sidebar shows the general Codex quota. Additional buckets can belong to individual models.
  const snapshot = limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits;
  const windows: CodexQuotaWindow[] = [];
  for (const window of [snapshot?.primary, snapshot?.secondary]) {
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    const { usedPercent, windowDurationMins, resetsAt } = window;
    windows.push({
      durationMinutes: typeof windowDurationMins === 'number' && Number.isSafeInteger(windowDurationMins)
        && windowDurationMins > 0 ? windowDurationMins : null,
      remainingPercent: Math.min(100, Math.max(0, 100 - Math.ceil(usedPercent))),
      resetsAt: typeof resetsAt === 'number' && Number.isSafeInteger(resetsAt)
        && resetsAt > 0 && resetsAt <= 8.64e12 ? resetsAt : null,
    });
  }
  const cards = limits?.rateLimitResetCredits;
  if (!cards || !Number.isSafeInteger(cards.availableCount) || cards.availableCount < 0) {
    return { windows };
  }
  const expirations = (cards.credits ?? [])
    .filter(({ status, expiresAt }) => status === 'available' && (
      expiresAt === null || (Number.isSafeInteger(expiresAt) && expiresAt > Date.now() / 1000 && expiresAt <= 8.64e12)
    ))
    .map(({ expiresAt }) => expiresAt)
    .sort((a, b) => (a ?? Infinity) - (b ?? Infinity))
    .slice(0, cards.availableCount);
  return { windows, resetCards: { availableCount: cards.availableCount, expirations } };
}

/** Used by provider routes and codexAccountsService to share and invalidate short-lived quota reads. */
export const codexQuotaService = {
  invalidateCache(): void {
    cacheGeneration += 1;
    cachedQuota = undefined;
    pendingRead = undefined;
  },

  async getQuota(): Promise<Quota> {
    if (cachedQuota && cachedQuota.expiresAt > Date.now()) return cachedQuota.quota;
    const generation = cacheGeneration;
    pendingRead ??= readQuota()
      .then((quota) => {
        if (generation === cacheGeneration) {
          cachedQuota = { quota, expiresAt: Date.now() + QUOTA_CACHE_MS };
        }
        return quota;
      })
      .catch(() => {
        throw new AppError('Codex quota is currently unavailable.', {
          code: 'CODEX_QUOTA_UNAVAILABLE',
          statusCode: 503,
        });
      })
      .finally(() => {
        if (generation === cacheGeneration) {
          pendingRead = undefined;
        }
      });
    return pendingRead;
  },
};
