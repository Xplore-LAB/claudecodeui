import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { codexQuotaService } from '@/modules/providers/services/codex-quota.service.js';
import type {
  CodexAccountSummary,
  CodexAccountsState,
  CodexDeviceLoginStatus,
} from '@/shared/types.js';
import { AppError, readObjectRecord, readOptionalString } from '@/shared/utils.js';

type ParsedAuthFile = {
  raw: string;
  contentHash: string;
  email: string | null;
  plan: string | null;
  accountId: string | null;
  authMode: 'chatgpt' | 'api_key' | 'unknown';
  valid: boolean;
};

type SlotPreferences = {
  serviceTier?: 'fast' | 'default';
  serviceTierExpiresAt?: string;
};

type DeviceLoginSession = {
  status: CodexDeviceLoginStatus;
  requestedSlot: string | null;
  stagingDir: string;
  child: ChildProcess | null;
  timeout: NodeJS.Timeout | null;
  updatedAt: number;
};

const DEFAULT_ENV_NAME = 'default';
const SLOT_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const DEVICE_CODE_STARTUP_TIMEOUT_MS = 15_000;
const DEVICE_LOGIN_TTL_MS = 15 * 60_000;
const FINISHED_SESSION_RETENTION_MS = 10 * 60_000;
const ANSI_ESCAPE_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

const deviceLoginSessions = new Map<string, DeviceLoginSession>();
let mutationQueue: Promise<unknown> = Promise.resolve();

function getCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
}

function getSwitcherRoot(): string {
  return process.env.CODEX_SWITCHER_DIR?.trim() || path.join(os.homedir(), '.codex-switcher');
}

function getAccountsDir(): string {
  return path.join(getSwitcherRoot(), 'env-accounts', DEFAULT_ENV_NAME);
}

function getActiveAuthPath(): string {
  return path.join(getCodexHome(), 'auth.json');
}

function getSlotDir(slot: string): string {
  return path.join(getAccountsDir(), slot);
}

function getSlotAuthPath(slot: string): string {
  return path.join(getSlotDir(slot), 'auth.json');
}

function getSlotPreferencesPath(slot: string): string {
  return path.join(getSlotDir(slot), 'preferences.json');
}

function getConfigTomlPath(): string {
  return path.join(getCodexHome(), 'config.toml');
}

async function readSlotPreferences(slot: string): Promise<SlotPreferences | null> {
  try {
    const raw = await readFile(getSlotPreferencesPath(slot), 'utf8');
    const parsed = readObjectRecord(JSON.parse(raw));
    if (!parsed) return null;
    const tier = readOptionalString(parsed.serviceTier);
    const expiresAt = readOptionalString(parsed.serviceTierExpiresAt);
    if (tier !== 'fast' && tier !== 'default') return null;
    return {
      serviceTier: tier,
      serviceTierExpiresAt: expiresAt ?? undefined,
    };
  } catch {
    return null;
  }
}

function resolveDesiredServiceTier(prefs: SlotPreferences | null, nowMs: number): 'fast' | 'default' {
  if (!prefs || prefs.serviceTier !== 'fast') return 'default';
  if (prefs.serviceTierExpiresAt) {
    const expiryMs = Date.parse(prefs.serviceTierExpiresAt);
    if (Number.isFinite(expiryMs) && nowMs > expiryMs) {
      return 'default';
    }
  }
  return 'fast';
}

async function applyServiceTierToConfigToml(desiredTier: 'fast' | 'default'): Promise<void> {
  const configPath = getConfigTomlPath();
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }

  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  let firstSectionIndex = lines.findIndex((line) => /^\s*\[/.test(line));
  if (firstSectionIndex === -1) firstSectionIndex = lines.length;

  const serviceTierLinePattern = /^(\s*service_tier\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s#]+))(.*)$/;
  let updated = false;
  for (let i = 0; i < firstSectionIndex; i += 1) {
    const match = lines[i].match(serviceTierLinePattern);
    if (!match) continue;
    const currentValue = match[2] ?? match[3] ?? match[4];
    if (currentValue === desiredTier) return;
    lines[i] = `${match[1]}"${desiredTier}"${match[5]}`;
    updated = true;
    break;
  }

  if (!updated) {
    if (desiredTier === 'default') return;
    lines.splice(firstSectionIndex, 0, `service_tier = "${desiredTier}"`);
  }

  await atomicWritePrivateFile(configPath, lines.join(eol));
}

async function syncServiceTierForActiveSlot(slots: StoredSlotRecord[], activeSlot: string | null): Promise<void> {
  const prefPairs = await Promise.all(
    slots.map(async (entry) => ({ slot: entry.slot, prefs: await readSlotPreferences(entry.slot) })),
  );
  // Only manage service_tier when at least one slot defines a per-account preference.
  const hasManagedPreferences = prefPairs.some((entry) => entry.prefs !== null);
  if (!hasManagedPreferences) return;

  const activePrefs = activeSlot ? prefPairs.find((entry) => entry.slot === activeSlot)?.prefs ?? null : null;
  const desiredTier = resolveDesiredServiceTier(activePrefs, Date.now());
  await applyServiceTierToConfigToml(desiredTier);
}

function validateSlotName(slot: string): string {
  const trimmed = slot.trim();
  if (!SLOT_NAME_PATTERN.test(trimmed) || trimmed === DEFAULT_ENV_NAME) {
    throw new AppError('Invalid Codex account slot name.', {
      code: 'INVALID_CODEX_ACCOUNT_SLOT',
      statusCode: 400,
    });
  }
  return trimmed;
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE_PATTERN, '');
}

function parseDeviceAuthPrompt(output: string): { verificationUrl: string | null; userCode: string | null } {
  const clean = stripAnsi(output);
  const urlMatch = clean.match(/https:\/\/auth\.openai\.com\/[^\s]+/i) ?? clean.match(/https:\/\/[^\s]+/i);
  const afterCodeLabel = clean.match(/one-time code[^\n]*\n\s*([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/i);
  const genericCode = clean.match(/\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/);
  return {
    verificationUrl: urlMatch?.[0] ?? null,
    userCode: (afterCodeLabel?.[1] ?? genericCode?.[1] ?? null)?.toUpperCase() ?? null,
  };
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    return readObjectRecord(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
  } catch {
    return null;
  }
}

function parseAuthContent(raw: string): ParsedAuthFile {
  const contentHash = createHash('sha256').update(raw).digest('hex');
  try {
    const auth = readObjectRecord(JSON.parse(raw)) ?? {};
    const tokens = readObjectRecord(auth.tokens) ?? {};
    const idToken = readOptionalString(tokens.id_token);
    const accessToken = readOptionalString(tokens.access_token);
    const apiKey = readOptionalString(auth.OPENAI_API_KEY);

    if (idToken || accessToken) {
      const payload = idToken ? decodeJwtPayload(idToken) : null;
      const openAiAuth = readObjectRecord(payload?.['https://api.openai.com/auth']);
      const email = readOptionalString(payload?.email) ?? readOptionalString(payload?.user) ?? null;
      const plan = readOptionalString(openAiAuth?.chatgpt_plan_type) ?? null;
      const accountId =
        readOptionalString(tokens.account_id) ??
        readOptionalString(openAiAuth?.chatgpt_account_id) ??
        null;
      return {
        raw,
        contentHash,
        email,
        plan,
        accountId,
        authMode: 'chatgpt',
        valid: true,
      };
    }

    if (apiKey) {
      return {
        raw,
        contentHash,
        email: null,
        plan: 'api',
        accountId: null,
        authMode: 'api_key',
        valid: true,
      };
    }
  } catch {
    // Fall through to invalid marker when auth.json is malformed.
  }

  return {
    raw,
    contentHash,
    email: null,
    plan: null,
    accountId: null,
    authMode: 'unknown',
    valid: false,
  };
}

async function readParsedAuthFile(filePath: string): Promise<ParsedAuthFile | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return parseAuthContent(raw);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function atomicWritePrivateFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(dir, `.${path.basename(targetPath)}.tmp.${process.pid}.${randomUUID()}`);
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    await chmod(tempPath, 0o600).catch(() => {});
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function readCurrentCliAccountHint(): Promise<string | null> {
  try {
    const value = (await readFile(path.join(getSwitcherRoot(), 'current_cli_account'), 'utf8')).trim();
    return value || null;
  } catch {
    return null;
  }
}

async function writeCurrentCliPointers(slot: string): Promise<void> {
  const root = getSwitcherRoot();
  await atomicWritePrivateFile(path.join(root, 'current_cli_env'), `${DEFAULT_ENV_NAME}\n`);
  await atomicWritePrivateFile(path.join(root, 'current_cli_account'), `${slot}\n`);
}

function authMatchesSlot(active: ParsedAuthFile, slot: ParsedAuthFile): boolean {
  if (active.contentHash === slot.contentHash) return true;
  if (active.authMode !== slot.authMode) return false;
  if (active.accountId && slot.accountId) {
    return active.accountId === slot.accountId;
  }
  if (active.email && slot.email) {
    return active.email.toLowerCase() === slot.email.toLowerCase();
  }
  return false;
}

type StoredSlotRecord = {
  slot: string;
  auth: ParsedAuthFile;
};

async function readStoredSlots(): Promise<StoredSlotRecord[]> {
  const accountsDir = getAccountsDir();
  let entries;
  try {
    entries = await readdir(accountsDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }

  const slotNames = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && SLOT_NAME_PATTERN.test(entry.name) && entry.name !== DEFAULT_ENV_NAME)
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  const results: StoredSlotRecord[] = [];
  for (const slot of slotNames) {
    const auth = await readParsedAuthFile(getSlotAuthPath(slot));
    if (auth && auth.valid) {
      results.push({ slot, auth });
    }
  }
  return results;
}

function resolveActiveSlotName(
  slots: StoredSlotRecord[],
  activeAuth: ParsedAuthFile | null,
  currentHint: string | null,
): string | null {
  if (!activeAuth || !activeAuth.valid) return null;

  if (currentHint) {
    const hinted = slots.find((entry) => entry.slot === currentHint);
    if (hinted && authMatchesSlot(activeAuth, hinted.auth)) {
      return hinted.slot;
    }
  }

  const exactHash = slots.find((entry) => entry.auth.contentHash === activeAuth.contentHash);
  if (exactHash) return exactHash.slot;

  if (activeAuth.accountId) {
    const byAccountId = slots.find(
      (entry) => entry.auth.authMode === activeAuth.authMode && entry.auth.accountId === activeAuth.accountId,
    );
    if (byAccountId) return byAccountId.slot;
  }

  if (activeAuth.email) {
    const activeEmailLower = activeAuth.email.toLowerCase();
    const byEmail = slots.find(
      (entry) => entry.auth.authMode === activeAuth.authMode && entry.auth.email?.toLowerCase() === activeEmailLower,
    );
    if (byEmail) return byEmail.slot;
  }

  return null;
}

function nextAutoSlotName(existingSlots: StoredSlotRecord[]): string {
  const used = new Set(existingSlots.map((entry) => entry.slot));
  let index = 1;
  while (used.has(`acc${index}`)) {
    index += 1;
  }
  return `acc${index}`;
}

async function buildAccountsState(): Promise<CodexAccountsState> {
  const [slots, activeAuth, currentHint] = await Promise.all([
    readStoredSlots(),
    readParsedAuthFile(getActiveAuthPath()),
    readCurrentCliAccountHint(),
  ]);
  const activeSlot = resolveActiveSlotName(slots, activeAuth, currentHint);
  const accounts: CodexAccountSummary[] = slots.map(({ slot, auth }) => ({
    slot,
    email: auth.email,
    plan: auth.plan,
    accountId: auth.accountId,
    authMode: auth.authMode,
    active: slot === activeSlot,
  }));
  return {
    activeSlot,
    activeEmail: activeAuth?.valid ? activeAuth.email : null,
    accounts,
  };
}

/**
 * Persists any rotated tokens from the active ~/.codex/auth.json back to its slot,
 * or snapshots an unsaved active login into a new slot so switching never drops credentials.
 */
async function syncOrSnapshotActiveAuth(): Promise<StoredSlotRecord[]> {
  const [slots, activeAuth, currentHint] = await Promise.all([
    readStoredSlots(),
    readParsedAuthFile(getActiveAuthPath()),
    readCurrentCliAccountHint(),
  ]);
  if (!activeAuth || !activeAuth.valid) {
    return slots;
  }

  const activeSlot = resolveActiveSlotName(slots, activeAuth, currentHint);
  if (activeSlot) {
    const matched = slots.find((entry) => entry.slot === activeSlot);
    if (matched && matched.auth.contentHash !== activeAuth.contentHash) {
      await atomicWritePrivateFile(getSlotAuthPath(activeSlot), activeAuth.raw);
      matched.auth = activeAuth;
    }
    return slots;
  }

  const snapshotSlot = nextAutoSlotName(slots);
  await atomicWritePrivateFile(getSlotAuthPath(snapshotSlot), activeAuth.raw);
  return readStoredSlots();
}

function withMutationLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = mutationQueue.then(operation, operation);
  mutationQueue = run.then(() => undefined, () => undefined);
  return run;
}

function pruneExpiredDeviceLogins(): void {
  const now = Date.now();
  for (const [id, session] of deviceLoginSessions.entries()) {
    const isFinished = session.status.status !== 'starting' && session.status.status !== 'pending';
    if (isFinished && now - session.updatedAt > FINISHED_SESSION_RETENTION_MS) {
      deviceLoginSessions.delete(id);
    }
  }
}

async function cleanupDeviceSessionResources(session: DeviceLoginSession): Promise<void> {
  if (session.timeout) {
    clearTimeout(session.timeout);
    session.timeout = null;
  }
  if (session.child && !session.child.killed) {
    try {
      session.child.kill('SIGTERM');
    } catch {
      // Process already exited.
    }
  }
  session.child = null;
  await rm(session.stagingDir, { recursive: true, force: true }).catch(() => {});
}

async function finalizeDeviceLogin(session: DeviceLoginSession): Promise<void> {
  const stagedAuth = await readParsedAuthFile(path.join(session.stagingDir, 'auth.json'));
  if (!stagedAuth || !stagedAuth.valid) {
    session.status = {
      ...session.status,
      status: 'failed',
      error: 'Codex login completed without writing a valid auth.json.',
    };
    session.updatedAt = Date.now();
    return;
  }

  const savedSlot = await withMutationLock(async () => {
    const slots = await syncOrSnapshotActiveAuth();
    const activeAuth = await readParsedAuthFile(getActiveAuthPath());
    const currentHint = await readCurrentCliAccountHint();
    const currentActiveSlot = resolveActiveSlotName(slots, activeAuth, currentHint);

    let targetSlot = session.requestedSlot;
    if (!targetSlot) {
      const existingMatch = slots.find((entry) => authMatchesSlot(stagedAuth, entry.auth));
      targetSlot = existingMatch ? existingMatch.slot : nextAutoSlotName(slots);
    }

    await atomicWritePrivateFile(getSlotAuthPath(targetSlot), stagedAuth.raw);

    // Activate automatically when no host auth exists yet or when refreshing the currently active slot.
    if (!activeAuth || !activeAuth.valid || currentActiveSlot === targetSlot) {
      await atomicWritePrivateFile(getActiveAuthPath(), stagedAuth.raw);
      await writeCurrentCliPointers(targetSlot);
      codexQuotaService.invalidateCache();
    }

    return targetSlot;
  });

  session.status = {
    ...session.status,
    status: 'completed',
    slot: savedSlot,
    email: stagedAuth.email,
    error: null,
  };
  session.updatedAt = Date.now();
}

/** Used by provider routes and codex runtime to list, switch, add, remove, and sync local Codex account slots. */
export const codexAccountsService = {
  async syncActiveAccountPreferences(): Promise<void> {
    const [slots, activeAuth, currentHint] = await Promise.all([
      readStoredSlots(),
      readParsedAuthFile(getActiveAuthPath()),
      readCurrentCliAccountHint(),
    ]);
    const activeSlot = resolveActiveSlotName(slots, activeAuth, currentHint);
    await syncServiceTierForActiveSlot(slots, activeSlot);
  },

  async listAccounts(): Promise<CodexAccountsState> {
    const state = await buildAccountsState();
    await this.syncActiveAccountPreferences().catch(() => {});
    return state;
  },

  async switchAccount(
    requestedSlot?: string,
    handoff?: { validate: () => Promise<void>; stop?: () => Promise<void>; reconnect: () => Promise<void> },
  ): Promise<CodexAccountsState> {
    const normalizedTarget = requestedSlot === undefined ? undefined : validateSlotName(requestedSlot);

    return withMutationLock(async () => {
      let slots = await syncOrSnapshotActiveAuth();
      if (slots.length === 0) {
        throw new AppError('No saved Codex accounts are available.', {
          code: 'NO_CODEX_ACCOUNTS',
          statusCode: 400,
        });
      }

      const activeAuth = await readParsedAuthFile(getActiveAuthPath());
      const currentHint = await readCurrentCliAccountHint();
      const activeSlot = resolveActiveSlotName(slots, activeAuth, currentHint);

      let target: StoredSlotRecord | undefined;
      if (normalizedTarget !== undefined) {
        target = slots.find((entry) => entry.slot === normalizedTarget);
        if (!target) {
          throw new AppError(`Codex account '${normalizedTarget}' was not found.`, {
            code: 'CODEX_ACCOUNT_NOT_FOUND',
            statusCode: 404,
          });
        }
      } else {
        if (slots.length < 2) {
          throw new AppError('Add another Codex account before switching.', {
            code: 'NO_OTHER_CODEX_ACCOUNT',
            statusCode: 400,
          });
        }
        const currentIndex = activeSlot ? slots.findIndex((entry) => entry.slot === activeSlot) : -1;
        target = slots[(currentIndex + 1) % slots.length];
      }

      await handoff?.validate();
      // Stop any live Codex terminal BEFORE writing auth.json so the exiting process
      // cannot overwrite the new credentials on shutdown, then sync any last token refresh.
      if (handoff?.stop) {
        await handoff.stop();
        slots = await syncOrSnapshotActiveAuth();
        target = slots.find((entry) => entry.slot === target!.slot) ?? target;
      }
      await atomicWritePrivateFile(getActiveAuthPath(), target.auth.raw);
      await writeCurrentCliPointers(target.slot);
      await syncServiceTierForActiveSlot(slots, target.slot);
      codexQuotaService.invalidateCache();
      await handoff?.reconnect();
      return buildAccountsState();
    });
  },

  async deleteAccount(requestedSlot: string): Promise<CodexAccountsState> {
    const slot = validateSlotName(requestedSlot);

    return withMutationLock(async () => {
      const slots = await readStoredSlots();
      const target = slots.find((entry) => entry.slot === slot);
      if (!target) {
        throw new AppError(`Codex account '${slot}' was not found.`, {
          code: 'CODEX_ACCOUNT_NOT_FOUND',
          statusCode: 404,
        });
      }

      const activeAuth = await readParsedAuthFile(getActiveAuthPath());
      const currentHint = await readCurrentCliAccountHint();
      const activeSlot = resolveActiveSlotName(slots, activeAuth, currentHint);
      if (activeSlot === slot) {
        throw new AppError('Switch to another Codex account before removing the active one.', {
          code: 'CANNOT_DELETE_ACTIVE_CODEX_ACCOUNT',
          statusCode: 400,
        });
      }

      await rm(getSlotDir(slot), { recursive: true, force: true });
      return buildAccountsState();
    });
  },

  async startDeviceLogin(requestedSlot?: string): Promise<CodexDeviceLoginStatus> {
    pruneExpiredDeviceLogins();
    const normalizedSlot = requestedSlot?.trim() ? validateSlotName(requestedSlot) : null;
    const loginId = randomUUID();
    const accountsDir = getAccountsDir();
    await mkdir(accountsDir, { recursive: true, mode: 0o700 });
    // Keep staging outside /tmp so Codex does not warn about temporary CODEX_HOME directories.
    const stagingDir = path.join(accountsDir, `.login-staging-${loginId}`);
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });

    const session: DeviceLoginSession = {
      status: {
        loginId,
        status: 'starting',
        verificationUrl: null,
        userCode: null,
        slot: normalizedSlot,
        email: null,
        error: null,
      },
      requestedSlot: normalizedSlot,
      stagingDir,
      child: null,
      timeout: null,
      updatedAt: Date.now(),
    };
    deviceLoginSessions.set(loginId, session);

    const codexCommand = process.env.CODEX_BIN?.trim() || 'codex';
    const child = spawn(codexCommand, ['login', '--device-auth'], {
      env: { ...process.env, CODEX_HOME: stagingDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    session.child = child;

    let combinedOutput = '';
    let settledReady = false;
    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const markReady = () => {
      if (!settledReady) {
        settledReady = true;
        resolveReady?.();
      }
    };

    const handleChunk = (chunk: Buffer | string) => {
      combinedOutput = (combinedOutput + String(chunk)).slice(-8000);
      if (session.status.status === 'starting') {
        const parsed = parseDeviceAuthPrompt(combinedOutput);
        if (parsed.verificationUrl && parsed.userCode) {
          session.status = {
            ...session.status,
            status: 'pending',
            verificationUrl: parsed.verificationUrl,
            userCode: parsed.userCode,
          };
          session.updatedAt = Date.now();
          markReady();
        }
      }
    };

    child.stdout?.on('data', handleChunk);
    child.stderr?.on('data', handleChunk);

    child.on('error', (error) => {
      if (session.status.status === 'cancelled') return;
      session.status = {
        ...session.status,
        status: 'failed',
        error: error.message || 'Failed to launch codex login.',
      };
      session.updatedAt = Date.now();
      void cleanupDeviceSessionResources(session);
      markReady();
    });

    child.on('close', (code) => {
      session.child = null;
      if (session.status.status === 'cancelled') {
        void cleanupDeviceSessionResources(session);
        markReady();
        return;
      }

      if (code === 0) {
        void finalizeDeviceLogin(session)
          .catch((error) => {
            session.status = {
              ...session.status,
              status: 'failed',
              error: error instanceof Error ? error.message : 'Failed to save Codex account.',
            };
            session.updatedAt = Date.now();
          })
          .finally(() => {
            void cleanupDeviceSessionResources(session);
            markReady();
          });
        return;
      }

      const cleanError = stripAnsi(combinedOutput).trim().split('\n').slice(-2).join(' ').trim();
      session.status = {
        ...session.status,
        status: 'failed',
        error: cleanError || `codex login exited with code ${code ?? 'unknown'}.`,
      };
      session.updatedAt = Date.now();
      void cleanupDeviceSessionResources(session);
      markReady();
    });

    session.timeout = setTimeout(() => {
      if (session.status.status === 'starting' || session.status.status === 'pending') {
        session.status = {
          ...session.status,
          status: 'failed',
          error: 'Codex device login timed out.',
        };
        session.updatedAt = Date.now();
        void cleanupDeviceSessionResources(session);
        markReady();
      }
    }, DEVICE_LOGIN_TTL_MS);

    const startupTimer = setTimeout(markReady, DEVICE_CODE_STARTUP_TIMEOUT_MS);
    await readyPromise;
    clearTimeout(startupTimer);

    if (session.status.status === 'starting') {
      session.status = {
        ...session.status,
        status: 'failed',
        error: 'Timed out waiting for Codex device login code.',
      };
      session.updatedAt = Date.now();
      await cleanupDeviceSessionResources(session);
    }

    if (session.status.status === 'failed') {
      throw new AppError(session.status.error || 'Failed to start Codex device login.', {
        code: 'CODEX_DEVICE_LOGIN_FAILED',
        statusCode: 502,
      });
    }

    return { ...session.status };
  },

  getDeviceLoginStatus(loginId: string): CodexDeviceLoginStatus {
    pruneExpiredDeviceLogins();
    const session = deviceLoginSessions.get(loginId);
    if (!session) {
      throw new AppError('Codex device login session not found.', {
        code: 'CODEX_DEVICE_LOGIN_NOT_FOUND',
        statusCode: 404,
      });
    }
    return { ...session.status };
  },

  async cancelDeviceLogin(loginId: string): Promise<CodexDeviceLoginStatus> {
    const session = deviceLoginSessions.get(loginId);
    if (!session) {
      throw new AppError('Codex device login session not found.', {
        code: 'CODEX_DEVICE_LOGIN_NOT_FOUND',
        statusCode: 404,
      });
    }
    if (session.status.status === 'starting' || session.status.status === 'pending') {
      session.status = {
        ...session.status,
        status: 'cancelled',
        error: null,
      };
      session.updatedAt = Date.now();
      await cleanupDeviceSessionResources(session);
    }
    return { ...session.status };
  },
};
