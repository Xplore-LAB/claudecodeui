import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { closeConnection, initializeDatabase, projectsDb, sessionsDb } from '@/modules/database/index.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';
import { AppError, normalizeProjectPath } from '@/shared/utils.js';

async function withIsolatedDatabase(runTest: () => void | Promise<void>): Promise<void> {
  const previousDatabasePath = process.env.DATABASE_PATH;
  const tempDirectory = await mkdtemp(path.join(tmpdir(), 'sessions-details-'));
  const databasePath = path.join(tempDirectory, 'auth.db');

  closeConnection();
  process.env.DATABASE_PATH = databasePath;
  await initializeDatabase();

  try {
    await runTest();
  } finally {
    closeConnection();
    if (previousDatabasePath === undefined) {
      delete process.env.DATABASE_PATH;
    } else {
      process.env.DATABASE_PATH = previousDatabasePath;
    }
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

test('getSessionDetailsById resolves the owning project for a disk-indexed session', async () => {
  await withIsolatedDatabase(() => {
    const projectPath = '/home/user/example-project';
    const sessionId = sessionsDb.createSession('provider-abc', 'claude', projectPath, 'My session');
    const projectRow = projectsDb.getProjectPath(projectPath);
    assert.ok(projectRow, 'project row should exist after createSession');

    const details = sessionsService.getSessionDetailsById(sessionId);

    assert.equal(details.sessionId, sessionId);
    assert.equal(details.provider, 'claude');
    assert.equal(details.summary, 'My session');
    assert.equal(details.isArchived, false);
    assert.equal(details.nativeSessionReady, true);
    assert.ok(details.project, 'project should be resolved');
    assert.equal(details.project?.projectId, projectRow?.project_id);
    // Paths are normalized to platform separators when stored.
    assert.equal(details.project?.fullPath, normalizeProjectPath(projectPath));
  });
});

test('getSessionDetailsById falls back to the provider-native id and returns the canonical app id', async () => {
  await withIsolatedDatabase(() => {
    const projectPath = '/home/user/alias-project';
    const appSessionId = sessionsDb.createAppSession('app-session-1', 'claude', projectPath);
    sessionsDb.assignProviderSessionId(appSessionId, 'provider-native-1');

    const details = sessionsService.getSessionDetailsById('provider-native-1');

    assert.equal(details.sessionId, appSessionId);
    assert.equal(details.project?.fullPath, normalizeProjectPath(projectPath));
  });
});

test('getSessionDetailsById throws SESSION_NOT_FOUND for unknown ids', async () => {
  await withIsolatedDatabase(() => {
    assert.throws(
      () => sessionsService.getSessionDetailsById('does-not-exist'),
      (error: unknown) => error instanceof AppError && error.code === 'SESSION_NOT_FOUND',
    );
  });
});

test('startup restore eligibility respects archive and workspace scope while details still resolve', async () => {
  const previousScope = process.env.CLOUDCLI_SESSION_PROVIDER;
  const previousRoot = process.env.CLOUDCLI_SESSION_ROOT;
  process.env.CLOUDCLI_SESSION_PROVIDER = 'codex';
  process.env.CLOUDCLI_SESSION_ROOT = '/home/user';
  try {
    await withIsolatedDatabase(() => {
      const projectPath = '/home/user/example-project';
      const active = sessionsDb.createSession('active', 'codex', projectPath);
      const outOfScope = sessionsDb.createSession('other-provider', 'claude', projectPath);
      assert.equal(sessionsService.getSessionDetailsById(active).canRestoreInWorkspace, true);
      assert.equal(sessionsService.getSessionDetailsById(outOfScope).canRestoreInWorkspace, false);

      sessionsDb.updateSessionIsArchived(active, true);
      assert.equal(sessionsService.getSessionDetailsById(active).canRestoreInWorkspace, false);
      sessionsDb.updateSessionIsArchived(active, false);
      projectsDb.updateProjectIsArchived(projectPath, true);
      assert.equal(sessionsService.getSessionDetailsById(active).canRestoreInWorkspace, false);
      assert.equal(sessionsService.getSessionDetailsById(active).project?.isArchived, true);
    });
  } finally {
    if (previousScope === undefined) delete process.env.CLOUDCLI_SESSION_PROVIDER;
    else process.env.CLOUDCLI_SESSION_PROVIDER = previousScope;
    if (previousRoot === undefined) delete process.env.CLOUDCLI_SESSION_ROOT;
    else process.env.CLOUDCLI_SESSION_ROOT = previousRoot;
  }
});

test('pending Codex sessions report that the native CLI must establish a record first', async () => {
  await withIsolatedDatabase(() => {
    sessionsDb.createAppSession('codex-pending', 'codex', '/tmp/native-codex');
    assert.equal(sessionsService.getSessionDetailsById('codex-pending').nativeSessionReady, false);
    sessionsDb.assignProviderSessionId('codex-pending', 'native-codex-id');
    assert.equal(sessionsService.getSessionDetailsById('codex-pending').nativeSessionReady, true);
  });
});
