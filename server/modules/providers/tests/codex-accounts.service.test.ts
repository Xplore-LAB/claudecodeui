import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import express, { type NextFunction, type Request, type Response } from 'express';

import { codexAppServer } from '@/modules/providers/list/codex/codex-app-server.client.js';
import providerRouter from '@/modules/providers/provider.routes.js';
import { codexAccountsService } from '@/modules/providers/services/codex-accounts.service.js';
import { codexQuotaService } from '@/modules/providers/services/codex-quota.service.js';
import { AppError } from '@/shared/utils.js';

function makeAuthJson(params: {
  email: string;
  accountId: string;
  plan?: string;
  refreshToken?: string;
}): string {
  const payload = Buffer.from(
    JSON.stringify({
      email: params.email,
      'https://api.openai.com/auth': {
        chatgpt_account_id: params.accountId,
        chatgpt_plan_type: params.plan ?? 'plus',
      },
    }),
    'utf8',
  ).toString('base64url');
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: `header.${payload}.sig`,
      access_token: `access-${params.accountId}`,
      refresh_token: params.refreshToken ?? `refresh-${params.accountId}`,
      account_id: params.accountId,
    },
  });
}

async function withTempCodexEnv(
  run: (ctx: { codexHome: string; switcherDir: string; baseUrl: string }) => Promise<void>,
): Promise<void> {
  const prevCodexHome = process.env.CODEX_HOME;
  const prevSwitcherDir = process.env.CODEX_SWITCHER_DIR;
  const prevCodexBin = process.env.CODEX_BIN;

  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'codex-accounts-test-'));
  const codexHome = path.join(tempRoot, 'codex-home');
  const switcherDir = path.join(tempRoot, 'codex-switcher');
  await mkdir(codexHome, { recursive: true });
  await mkdir(path.join(switcherDir, 'env-accounts', 'default'), { recursive: true });

  process.env.CODEX_HOME = codexHome;
  process.env.CODEX_SWITCHER_DIR = switcherDir;

  const app = express().use(express.json()).use('/api/providers', providerRouter);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AppError) {
      res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }
    res.status(500).json({ success: false, error: { code: 'INTERNAL_ERROR' } });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  try {
    const address = server.address() as AddressInfo;
    codexQuotaService.invalidateCache();
    await run({ codexHome, switcherDir, baseUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    if (prevSwitcherDir === undefined) delete process.env.CODEX_SWITCHER_DIR;
    else process.env.CODEX_SWITCHER_DIR = prevSwitcherDir;
    if (prevCodexBin === undefined) delete process.env.CODEX_BIN;
    else process.env.CODEX_BIN = prevCodexBin;
    codexQuotaService.invalidateCache();
    await rm(tempRoot, { recursive: true, force: true });
  }
}

test('switches Codex accounts in cycle, syncs rotated refresh tokens back, and invalidates quota cache', async (t) => {
  await withTempCodexEnv(async ({ codexHome, switcherDir, baseUrl }) => {
    const acc1SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc1');
    const acc2SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc2');
    await mkdir(acc1SlotDir, { recursive: true });
    await mkdir(acc2SlotDir, { recursive: true });

    const acc1Old = makeAuthJson({ email: 'one@example.com', accountId: 'acct-1', plan: 'plus', refreshToken: 'old-r1' });
    const acc1Rotated = makeAuthJson({ email: 'one@example.com', accountId: 'acct-1', plan: 'plus', refreshToken: 'new-r1' });
    const acc2Auth = makeAuthJson({ email: 'two@example.com', accountId: 'acct-2', plan: 'prolite', refreshToken: 'r2' });

    await writeFile(path.join(acc1SlotDir, 'auth.json'), acc1Old, 'utf8');
    await writeFile(path.join(acc2SlotDir, 'auth.json'), acc2Auth, 'utf8');
    await writeFile(path.join(codexHome, 'auth.json'), acc1Rotated, 'utf8');
    await writeFile(path.join(switcherDir, 'current_cli_account'), 'acc1\n', 'utf8');

    const upstream = t.mock.method(codexAppServer, 'readAccountRateLimits');
    upstream.mock.mockImplementationOnce(async () => ({
      rateLimits: { primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: null } },
    }), 0);
    upstream.mock.mockImplementationOnce(async () => ({
      rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: null } },
    }), 1);

    // Warm quota cache for acc1.
    const quotaBefore = await codexQuotaService.getQuota();
    assert.equal(quotaBefore.windows[0]?.remainingPercent, 10);

    const listRes = await fetch(`${baseUrl}/api/providers/codex/accounts`);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json() as { data: { activeSlot: string; accounts: Array<{ slot: string; active: boolean; plan: string }> } };
    assert.equal(listBody.data.activeSlot, 'acc1');
    assert.equal(listBody.data.accounts.length, 2);

    // Cycle switch without specifying slot -> should switch to acc2.
    const switchRes = await fetch(`${baseUrl}/api/providers/codex/accounts/switch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(switchRes.status, 200);
    const switchBody = await switchRes.json() as { data: { activeSlot: string; activeEmail: string } };
    assert.equal(switchBody.data.activeSlot, 'acc2');
    assert.equal(switchBody.data.activeEmail, 'two@example.com');

    // Active auth.json now holds acc2, and acc1 slot preserved the rotated refresh token.
    assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc2Auth);
    assert.equal(await readFile(path.join(acc1SlotDir, 'auth.json'), 'utf8'), acc1Rotated);
    assert.equal((await readFile(path.join(switcherDir, 'current_cli_account'), 'utf8')).trim(), 'acc2');

    // Quota cache was invalidated so the next read queries upstream immediately for acc2.
    const quotaAfter = await codexQuotaService.getQuota();
    assert.equal(quotaAfter.windows[0]?.remainingPercent, 90);
    assert.equal(upstream.mock.callCount(), 2);

    // Cannot delete active slot acc2, but can delete inactive slot acc1.
    const deleteActive = await fetch(`${baseUrl}/api/providers/codex/accounts/acc2`, { method: 'DELETE' });
    assert.equal(deleteActive.status, 400);

    const deleteInactive = await fetch(`${baseUrl}/api/providers/codex/accounts/acc1`, { method: 'DELETE' });
    assert.equal(deleteInactive.status, 200);
    const afterDelete = await deleteInactive.json() as { data: { accounts: Array<{ slot: string }> } };
    assert.deepEqual(afterDelete.data.accounts.map((a) => a.slot), ['acc2']);
  });
});

test('auto-snapshots an unsaved active auth.json before switching to a saved slot', async () => {
  await withTempCodexEnv(async ({ codexHome, switcherDir }) => {
    const acc2SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc2');
    await mkdir(acc2SlotDir, { recursive: true });

    const unsavedActive = makeAuthJson({ email: 'orig@example.com', accountId: 'acct-orig' });
    const acc2Auth = makeAuthJson({ email: 'two@example.com', accountId: 'acct-2' });
    await writeFile(path.join(codexHome, 'auth.json'), unsavedActive, 'utf8');
    await writeFile(path.join(acc2SlotDir, 'auth.json'), acc2Auth, 'utf8');

    const phases: string[] = [];
    await assert.rejects(codexAccountsService.switchAccount('acc2', {
      validate: async () => { throw new Error('terminal busy'); },
      reconnect: async () => { assert.fail('a busy terminal must stay connected'); },
    }), /terminal busy/);
    assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), unsavedActive);
    const switched = await codexAccountsService.switchAccount('acc2', {
      validate: async () => { phases.push('validate'); },
      reconnect: async () => {
        assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc2Auth);
        phases.push('reconnected');
      },
    });
    assert.deepEqual(phases, ['validate', 'reconnected']);
    assert.equal(switched.activeSlot, 'acc2');
    assert.deepEqual(
      switched.accounts.map((a) => ({ slot: a.slot, email: a.email, active: a.active })),
      [
        { slot: 'acc1', email: 'orig@example.com', active: false },
        { slot: 'acc2', email: 'two@example.com', active: true },
      ],
    );
  });
});

test('runs device-code login into staging dir and saves new account without clobbering active login', async () => {
  await withTempCodexEnv(async ({ codexHome, switcherDir }) => {
    const acc1SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc1');
    await mkdir(acc1SlotDir, { recursive: true });
    const acc1Auth = makeAuthJson({ email: 'one@example.com', accountId: 'acct-1' });
    await writeFile(path.join(acc1SlotDir, 'auth.json'), acc1Auth, 'utf8');
    await writeFile(path.join(codexHome, 'auth.json'), acc1Auth, 'utf8');

    const newAuth = makeAuthJson({ email: 'fresh@example.com', accountId: 'acct-fresh', plan: 'pro' });
    const fakeCodexPath = path.join(switcherDir, 'fake-codex.mjs');
    await writeFile(
      fakeCodexPath,
      [
        '#!/usr/bin/env node',
        'import { writeFileSync } from "node:fs";',
        'import path from "node:path";',
        'console.log("1. Open this link in your browser and sign in to your account\\n   https://auth.openai.com/codex/device\\n\\n2. Enter this one-time code (expires in 15 minutes)\\n   ABCD-98765");',
        `setTimeout(() => { writeFileSync(path.join(process.env.CODEX_HOME, "auth.json"), ${JSON.stringify(newAuth)}, "utf8"); process.exit(0); }, 80);`,
      ].join('\n'),
      'utf8',
    );
    await chmod(fakeCodexPath, 0o755);
    process.env.CODEX_BIN = fakeCodexPath;

    const started = await codexAccountsService.startDeviceLogin();
    assert.equal(started.status, 'pending');
    assert.equal(started.verificationUrl, 'https://auth.openai.com/codex/device');
    assert.equal(started.userCode, 'ABCD-98765');

    let finalStatus = started;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      finalStatus = codexAccountsService.getDeviceLoginStatus(started.loginId);
      if (finalStatus.status === 'completed' || finalStatus.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }

    assert.equal(finalStatus.status, 'completed');
    assert.equal(finalStatus.slot, 'acc2');
    assert.equal(finalStatus.email, 'fresh@example.com');

    // Original active login stayed intact until the user switches.
    assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc1Auth);
    const listed = await codexAccountsService.listAccounts();
    assert.equal(listed.activeSlot, 'acc1');
    assert.deepEqual(listed.accounts.map((a) => a.slot), ['acc1', 'acc2']);
  });
});

test('syncs per-account Fast mode service_tier on switch and reverts after expiration', async (t) => {
  await withTempCodexEnv(async ({ codexHome, switcherDir }) => {
    const acc1SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc1');
    const acc2SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc2');
    await mkdir(acc1SlotDir, { recursive: true });
    await mkdir(acc2SlotDir, { recursive: true });

    const acc1Auth = makeAuthJson({ email: 'team@example.com', accountId: 'acct-1', plan: 'team' });
    const acc2Auth = makeAuthJson({ email: 'pro@example.com', accountId: 'acct-2', plan: 'prolite' });
    await writeFile(path.join(acc1SlotDir, 'auth.json'), acc1Auth, 'utf8');
    await writeFile(path.join(acc2SlotDir, 'auth.json'), acc2Auth, 'utf8');
    await writeFile(
      path.join(acc1SlotDir, 'preferences.json'),
      JSON.stringify({ serviceTier: 'fast', serviceTierExpiresAt: '2026-12-31T23:59:59+08:00' }),
      'utf8',
    );
    await writeFile(path.join(codexHome, 'auth.json'), acc2Auth, 'utf8');
    await writeFile(
      path.join(codexHome, 'config.toml'),
      'model = "gpt-6.2-sol"\nservice_tier = "default"\n\n[features]\nmemories = true\n',
      'utf8',
    );

    let now = Date.parse('2026-12-20T10:00:00+08:00');
    t.mock.method(Date, 'now', () => now);

    // Switching to acc1 before expiry turns Fast mode on.
    await codexAccountsService.switchAccount('acc1');
    let configText = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(configText, /^service_tier = "fast"$/m);
    assert.match(configText, /\[features\]\nmemories = true/);

    // Switching back to acc2 restores default tier.
    await codexAccountsService.switchAccount('acc2');
    configText = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(configText, /^service_tier = "default"$/m);

    // Switching back to acc1 re-enables Fast mode while still before Dec 31 night.
    await codexAccountsService.switchAccount('acc1');
    configText = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(configText, /^service_tier = "fast"$/m);

    // After 2026-12-31 23:59:59+08:00, syncing automatically reverts to default.
    now = Date.parse('2027-01-01T00:00:01+08:00');
    await codexAccountsService.syncActiveAccountPreferences();
    configText = await readFile(path.join(codexHome, 'config.toml'), 'utf8');
    assert.match(configText, /^service_tier = "default"$/m);
  });
});

test('stops the old Codex terminal before swapping auth.json and preserves last-second token writes', async () => {
  await withTempCodexEnv(async ({ codexHome, switcherDir }) => {
    const acc1SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc1');
    const acc2SlotDir = path.join(switcherDir, 'env-accounts', 'default', 'acc2');
    await mkdir(acc1SlotDir, { recursive: true });
    await mkdir(acc2SlotDir, { recursive: true });

    const acc1Initial = makeAuthJson({ email: 'one@example.com', accountId: 'acct-1', refreshToken: 'r1-initial' });
    const acc1OnExit = makeAuthJson({ email: 'one@example.com', accountId: 'acct-1', refreshToken: 'r1-flushed-on-exit' });
    const acc2Auth = makeAuthJson({ email: 'two@example.com', accountId: 'acct-2', refreshToken: 'r2' });

    await writeFile(path.join(acc1SlotDir, 'auth.json'), acc1Initial, 'utf8');
    await writeFile(path.join(acc2SlotDir, 'auth.json'), acc2Auth, 'utf8');
    await writeFile(path.join(codexHome, 'auth.json'), acc1Initial, 'utf8');

    const order: string[] = [];
    await codexAccountsService.switchAccount('acc2', {
      validate: async () => { order.push('validate'); },
      stop: async () => {
        order.push('stop');
        // auth.json must still belong to acc1 while the old terminal is stopping.
        assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc1Initial);
        // Simulate the old Codex process flushing a rotated refresh token right as it exits.
        await writeFile(path.join(codexHome, 'auth.json'), acc1OnExit, 'utf8');
      },
      reconnect: async () => {
        order.push('reconnect');
        // auth.json must already hold acc2 before the resumed terminal launches.
        assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc2Auth);
      },
    });

    assert.deepEqual(order, ['validate', 'stop', 'reconnect']);
    assert.equal(await readFile(path.join(codexHome, 'auth.json'), 'utf8'), acc2Auth);
    assert.equal(await readFile(path.join(acc1SlotDir, 'auth.json'), 'utf8'), acc1OnExit);
  });
});
