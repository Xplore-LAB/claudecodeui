import assert from 'node:assert/strict';
import test from 'node:test';

import { AppError } from '@/shared/utils.js';

import { createAuthService } from '../auth.service.js';

type AuthDependencies = Parameters<typeof createAuthService>[0];

function createDependencies(overrides: Partial<AuthDependencies> = {}): AuthDependencies {
  return {
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => ({ id: 1, username, password_hash: passwordHash }),
      getUserByUsername: () => undefined,
      getFirstUser: () => ({ id: 1, username: 'alice' }),
      updateLastLogin: () => undefined,
    },
    transaction: {
      begin: () => undefined,
      commit: () => undefined,
      rollback: () => undefined,
    },
    hashPassword: async () => 'hashed-password',
    comparePassword: async () => false,
    generateToken: () => 'signed-token',
    ...overrides,
  };
}

test('register hashes credentials and commits through injected dependencies', async () => {
  const operations: string[] = [];
  const service = createAuthService(createDependencies({
    transaction: {
      begin: () => operations.push('begin'),
      commit: () => operations.push('commit'),
      rollback: () => operations.push('rollback'),
    },
    hashPassword: async (password) => {
      operations.push(`hash:${password}`);
      return 'hash';
    },
    users: {
      hasUsers: () => false,
      createUser: (username, passwordHash) => {
        operations.push(`create:${username}:${passwordHash}`);
        return { id: 1, username, password_hash: passwordHash };
      },
      getUserByUsername: () => undefined,
      getFirstUser: () => undefined,
      updateLastLogin: (userId) => operations.push(`login:${userId}`),
    },
  }));

  const result = await service.register('alice', 'secret12');

  assert.equal(result.token, 'signed-token');
  assert.deepEqual(operations, ['begin', 'hash:secret12', 'create:alice:hash', 'commit', 'login:1']);
});

test('login rejects an invalid password without issuing a token', async () => {
  let tokenIssued = false;
  const service = createAuthService(createDependencies({
    users: {
      hasUsers: () => true,
      createUser: () => { throw new Error('unused'); },
      getUserByUsername: () => ({ id: 1, username: 'alice', password_hash: 'hash' }),
      getFirstUser: () => ({ id: 1, username: 'alice' }),
      updateLastLogin: () => undefined,
    },
    comparePassword: async () => false,
    generateToken: () => {
      tokenIssued = true;
      return 'token';
    },
  }));

  await assert.rejects(
    service.login('alice', 'wrong-password'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_INVALID_CREDENTIALS',
  );
  assert.equal(tokenIssued, false);
});

test('refreshSession issues a replacement token for the authenticated user', () => {
  let tokenUser: { id: number | bigint; username: string } | undefined;
  const service = createAuthService(createDependencies({
    generateToken: (user) => {
      tokenUser = user;
      return 'replacement-token';
    },
  }));

  const result = service.refreshSession({ id: 7, username: 'alice' });

  assert.deepEqual(result, { token: 'replacement-token' });
  assert.deepEqual(tokenUser, { id: 7, username: 'alice' });
});

test('status advertises key login without exposing the configured hash', () => {
  const service = createAuthService(createDependencies({ accessKeyHash: 'private-hash' }));
  assert.deepEqual(service.getStatus(), {
    needsSetup: true, isAuthenticated: false, accessKeyEnabled: true,
  });
  assert.equal(createAuthService(createDependencies()).getStatus().accessKeyEnabled, false);
});

test('access key login verifies the configured hash and signs in to the existing user', async () => {
  const comparisons: string[][] = [];
  const dependencies = createDependencies({
    accessKeyHash: 'private-hash',
    comparePassword: async (key, hash) => {
      comparisons.push([key, hash]);
      return key === 'example-key';
    },
  });
  let lastLogin: number | undefined;
  dependencies.users.updateLastLogin = (id) => { lastLogin = id; };
  const service = createAuthService(dependencies);

  assert.deepEqual(await service.loginWithAccessKey('example-key', 'browser'), {
    success: true, user: { id: 1, username: 'alice' }, token: 'signed-token',
  });
  assert.deepEqual(comparisons, [['example-key', 'private-hash']]);
  assert.equal(lastLogin, 1);
});

test('disabled, missing, malformed and incorrect access keys never issue a session', async () => {
  let issued = 0;
  const dependencies = createDependencies({ generateToken: () => { issued++; return 'token'; } });
  await assert.rejects(createAuthService(dependencies).loginWithAccessKey('example-key'),
    (error: unknown) => error instanceof AppError && error.statusCode === 403);
  const service = createAuthService({ ...dependencies, accessKeyHash: 'private-hash' });
  for (const input of [undefined, null, 123, {}, '', 'x'.repeat(129)]) {
    await assert.rejects(service.loginWithAccessKey(input),
      (error: unknown) => error instanceof AppError && error.statusCode === 400);
  }
  await assert.rejects(service.loginWithAccessKey('wrong-key'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_ACCESS_KEY_INVALID');
  assert.equal(issued, 0);
});

test('key attempts are throttled, isolated by client, and expire after fifteen minutes', async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  let comparisons = 0;
  try {
    const service = createAuthService(createDependencies({
      accessKeyHash: 'private-hash',
      comparePassword: async (key) => { comparisons++; return key === 'example-key'; },
    }));
    for (let count = 0; count < 10; count++) {
      await assert.rejects(service.loginWithAccessKey('wrong-key', 'client-a'));
    }
    await assert.rejects(service.loginWithAccessKey('example-key', 'client-a'),
      (error: unknown) => error instanceof AppError && error.statusCode === 429);
    assert.equal(comparisons, 10);
    assert.equal((await service.loginWithAccessKey('example-key', 'client-b')).success, true);
    now += 15 * 60 * 1000;
    assert.equal((await service.loginWithAccessKey('example-key', 'client-a')).success, true);
  } finally {
    Date.now = realNow;
  }
});

test('successful key login clears failed attempts and requires an active existing user', async () => {
  const dependencies = createDependencies({
    accessKeyHash: 'private-hash', comparePassword: async (key) => key === 'example-key',
  });
  const service = createAuthService(dependencies);
  for (let cycle = 0; cycle < 2; cycle++) {
    for (let count = 0; count < 9; count++) {
      await assert.rejects(service.loginWithAccessKey('wrong-key'));
    }
    assert.equal((await service.loginWithAccessKey('example-key')).success, true);
  }
  dependencies.users.getFirstUser = () => undefined;
  await assert.rejects(service.loginWithAccessKey('example-key'),
    (error: unknown) => error instanceof AppError && error.code === 'AUTH_USER_REQUIRED');
});
