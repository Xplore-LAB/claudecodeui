import { AppError } from '@/shared/utils.js';

type AuthUser = {
  id: number | bigint;
  username: string;
};

type AuthLoginUser = AuthUser & { password_hash: string };

type AuthDependencies = {
  users: {
    hasUsers(): boolean;
    createUser(username: string, passwordHash: string): AuthUser;
    getUserByUsername(username: string): AuthLoginUser | undefined;
    getFirstUser(): AuthUser | undefined;
    updateLastLogin(userId: number): void;
  };
  transaction: {
    begin(): void;
    commit(): void;
    rollback(): void;
  };
  hashPassword(password: string): Promise<string>;
  comparePassword(password: string, passwordHash: string): Promise<boolean>;
  generateToken(user: AuthUser): string;
  accessKeyHash?: string;
};

function numericUserId(userId: number | bigint): number {
  return Number(userId);
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/**
 * Used by auth.module and auth tests to assemble authentication around explicit
 * persistence, crypto, transaction, and token dependencies.
 */
export function createAuthService(dependencies: AuthDependencies) {
  // Limit failed key guesses before doing expensive bcrypt work. Entries expire
  // and the map is bounded so unauthenticated clients cannot grow it forever.
  const keyAttempts = new Map<string, { count: number; resetsAt: number }>();

  return {
    getStatus() {
      return {
        needsSetup: !dependencies.users.hasUsers(),
        isAuthenticated: false,
        accessKeyEnabled: Boolean(dependencies.accessKeyHash),
      };
    },

    async register(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';

      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }
      if (username.length < 3 || password.length < 6) {
        throw new AppError(
          'Username must be at least 3 characters, password at least 6 characters',
          { code: 'AUTH_CREDENTIALS_TOO_SHORT', statusCode: 400 },
        );
      }

      dependencies.transaction.begin();
      try {
        if (dependencies.users.hasUsers()) {
          throw new AppError('User already exists. This is a single-user system.', {
            code: 'AUTH_USER_ALREADY_CONFIGURED',
            statusCode: 403,
          });
        }

        const passwordHash = await dependencies.hashPassword(password);
        const user = dependencies.users.createUser(username, passwordHash);
        const token = dependencies.generateToken(user);
        dependencies.transaction.commit();
        dependencies.users.updateLastLogin(numericUserId(user.id));

        return {
          success: true,
          user: { id: user.id, username: user.username },
          token,
        };
      } catch (error) {
        dependencies.transaction.rollback();
        if (isUniqueConstraintError(error)) {
          throw new AppError('Username already exists', {
            code: 'AUTH_USERNAME_CONFLICT',
            statusCode: 409,
          });
        }
        throw error;
      }
    },

    async login(usernameInput: unknown, passwordInput: unknown) {
      const username = typeof usernameInput === 'string' ? usernameInput : '';
      const password = typeof passwordInput === 'string' ? passwordInput : '';
      if (!username || !password) {
        throw new AppError('Username and password are required', {
          code: 'AUTH_CREDENTIALS_REQUIRED',
          statusCode: 400,
        });
      }

      const user = dependencies.users.getUserByUsername(username);
      const validPassword = user
        ? await dependencies.comparePassword(password, user.password_hash)
        : false;
      if (!user || !validPassword) {
        throw new AppError('Invalid username or password', {
          code: 'AUTH_INVALID_CREDENTIALS',
          statusCode: 401,
        });
      }

      dependencies.users.updateLastLogin(numericUserId(user.id));
      return {
        success: true,
        user: { id: user.id, username: user.username },
        token: dependencies.generateToken(user),
      };
    },

    async loginWithAccessKey(accessKeyInput: unknown, clientId = 'local') {
      if (!dependencies.accessKeyHash) {
        throw new AppError('Access key login is not enabled', {
          code: 'AUTH_ACCESS_KEY_DISABLED', statusCode: 403,
        });
      }
      if (typeof accessKeyInput !== 'string' || !accessKeyInput || accessKeyInput.length > 128) {
        throw new AppError('A valid access key is required', {
          code: 'AUTH_ACCESS_KEY_REQUIRED', statusCode: 400,
        });
      }

      const now = Date.now();
      for (const [id, attempt] of keyAttempts) {
        if (attempt.resetsAt <= now) keyAttempts.delete(id);
      }
      const attempt = keyAttempts.get(clientId);
      if ((attempt && attempt.count >= 10) || (!attempt && keyAttempts.size >= 1000)) {
        throw new AppError('Too many access key attempts. Please try again later.', {
          code: 'AUTH_ACCESS_KEY_RATE_LIMITED', statusCode: 429,
        });
      }
      keyAttempts.set(clientId, {
        count: (attempt?.count ?? 0) + 1,
        resetsAt: attempt?.resetsAt ?? now + 15 * 60 * 1000,
      });

      const validKey = await dependencies.comparePassword(accessKeyInput, dependencies.accessKeyHash);
      if (!validKey) {
        throw new AppError('Invalid access key', {
          code: 'AUTH_ACCESS_KEY_INVALID', statusCode: 401,
        });
      }
      const user = dependencies.users.getFirstUser();
      if (!user) {
        throw new AppError('Set up an account before using access key login', {
          code: 'AUTH_USER_REQUIRED', statusCode: 503,
        });
      }

      keyAttempts.delete(clientId);
      dependencies.users.updateLastLogin(numericUserId(user.id));
      return {
        success: true,
        user: { id: user.id, username: user.username },
        token: dependencies.generateToken(user),
      };
    },

    getCurrentUser(user: unknown) {
      return { user };
    },

    refreshSession(user: unknown) {
      if (
        typeof user !== 'object'
        || user === null
        || !('id' in user)
        || !('username' in user)
        || (typeof user.id !== 'number' && typeof user.id !== 'bigint')
        || typeof user.username !== 'string'
      ) {
        throw new AppError('Authenticated user is required', {
          code: 'AUTH_USER_REQUIRED',
          statusCode: 401,
        });
      }

      return { token: dependencies.generateToken(user as AuthUser) };
    },

    logout() {
      return { success: true, message: 'Logged out successfully' };
    },
  };
}
