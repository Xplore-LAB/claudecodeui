import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import readline from 'node:readline';

import type { ProviderModelOption } from '@/shared/types.js';
import { AppError, readObjectRecord, readOptionalString } from '@/shared/utils.js';

/**
 * Minimal JSON-RPC client for `codex app-server`.
 *
 * Codex ships two entry points and they expose different things. The
 * `@openai/codex-sdk` this app runs conversations through is a wrapper around
 * `codex exec`, and its whole surface is `startThread` and `resumeThread` —
 * there is no way to branch a thread or to resume one partway. The same
 * binary's `app-server` subcommand speaks JSON-RPC and does have that
 * primitive, `thread/fork`, which is what the Codex IDE clients build their
 * own "fork" and "edit an earlier message" on top of.
 *
 * So this is a second transport to the same CLI, opened only for the
 * operations the SDK cannot express. Everything else still goes through the
 * SDK.
 */

/** How long a single request may take before the child is killed. */
const REQUEST_TIMEOUT_MS = 30_000;
const terminalModelCatalogs = new Map<string, { expiresAt: number; result: Promise<ProviderModelOption[]> }>();

type JsonRpcResponse = {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string };
};

type RateLimitWindow = {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
};

type RateLimitSnapshot = {
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
};

type AccountRateLimits = {
  rateLimitResetCredits?: {
    availableCount: number;
    credits?: Array<{ status: string; expiresAt: number | null }> | null;
  } | null;
  rateLimits?: RateLimitSnapshot | null;
  rateLimitsByLimitId?: Record<string, RateLimitSnapshot> | null;
};

/**
 * One fork of a Codex thread.
 *
 * `path` is returned by the server rather than reconstructed: the rollout
 * lands in today's date directory, not next to the file it was copied from,
 * so deriving it from the source path would be wrong roughly every day.
 */
export type CodexThreadFork = {
  threadId: string;
  path: string;
};

/**
 * Resolves the `codex` launcher shipped in node_modules.
 *
 * Deliberately not the `codex` on PATH: a machine can have a second, older
 * install, and the protocol this speaks is only guaranteed against the
 * version this package depends on.
 */
function resolveCodexLauncher(): string {
  const require_ = createRequire(import.meta.url);
  try {
    return require_.resolve('@openai/codex/bin/codex.js');
  } catch {
    throw new AppError('The Codex CLI package is not installed.', {
      code: 'CODEX_APP_SERVER_UNAVAILABLE',
      statusCode: 501,
    });
  }
}

/**
 * Runs one exchange against a freshly spawned `codex app-server`.
 *
 * A process per operation rather than a pooled long-lived one: the handshake
 * costs a fraction of a second, forking happens at most once per user action,
 * and a shared child would need lifecycle handling — restarts, back-pressure,
 * a crash taking every pending fork with it — for no measurable gain next to
 * the model turn that follows.
 */
async function withAppServer<T>(
  run: (call: (method: string, params: unknown) => Promise<unknown>) => Promise<T>,
  terminalCwd?: string,
  experimentalApi = false,
): Promise<T> {
  // Model menus use the same installation and project configuration as the retained terminal.
  const command = terminalCwd ? 'codex' : process.execPath;
  const args = terminalCwd ? ['app-server'] : [resolveCodexLauncher(), 'app-server'];
  const child = spawn(command, args, {
    cwd: terminalCwd,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  // The server logs sandbox and skill warnings to stderr on every start. They
  // are not failures and drowning the app log in them helps nobody, so stderr
  // is only kept around to explain a spawn that dies.
  let stderr = '';
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-2000);
  });

  let nextRequestId = 1;
  const pending = new Map<number, (response: JsonRpcResponse) => void>();
  let exitReason: string | null = null;

  const reader = readline.createInterface({ input: child.stdout });
  reader.on('line', (line) => {
    if (!line.trim()) {
      return;
    }
    let message: JsonRpcResponse;
    try {
      message = JSON.parse(line) as JsonRpcResponse;
    } catch {
      // Server-to-client notifications and any non-JSON banner are not
      // replies to anything this client asked for.
      return;
    }
    if (typeof message.id !== 'number') {
      return;
    }
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });

  const failPending = (reason: string) => {
    exitReason = reason;
    for (const resolve of pending.values()) {
      resolve({ error: { message: reason } });
    }
    pending.clear();
  };

  child.on('error', (error) => failPending(error.message));
  child.on('exit', (code, signal) => {
    failPending(`codex app-server exited (code ${code ?? 'null'}, signal ${signal ?? 'null'})`);
  });
  // A child that dies mid-request leaves its pipes broken, and the next write
  // raises EPIPE on the stream rather than at the call site. Without a
  // listener that is an unhandled 'error' event, which takes the whole server
  // down over one failed fork.
  child.stdin?.on('error', (error) => failPending(error.message));
  child.stdout?.on('error', (error) => failPending(error.message));
  child.stderr?.on('error', () => {});

  const call = (method: string, params: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (exitReason) {
        reject(new AppError(`Codex app-server is not running: ${exitReason}`, {
          code: 'CODEX_APP_SERVER_UNAVAILABLE',
          statusCode: 502,
        }));
        return;
      }

      const id = nextRequestId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new AppError(`Codex app-server did not answer "${method}" within ${REQUEST_TIMEOUT_MS}ms.`, {
          code: 'CODEX_APP_SERVER_TIMEOUT',
          statusCode: 504,
        }));
      }, REQUEST_TIMEOUT_MS);

      pending.set(id, (response) => {
        clearTimeout(timer);
        if (response.error) {
          reject(new AppError(response.error.message || `Codex app-server rejected "${method}".`, {
            code: 'CODEX_APP_SERVER_ERROR',
            statusCode: 502,
            details: { method, rpcCode: response.error.code },
          }));
          return;
        }
        resolve(response.result);
      });

      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });

  try {
    // Only the native queue methods need experimental capabilities.
    await call('initialize', {
      clientInfo: { name: 'cloudcli', title: 'CloudCLI', version: '1' },
      capabilities: experimentalApi ? { experimentalApi: true } : {},
    });
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`);

    return await run(call);
  } catch (error) {
    if (error instanceof AppError && exitReason) {
      throw new AppError(`${error.message}${stderr ? ` — ${stderr.trim().split('\n').slice(-1)[0]}` : ''}`, {
        code: error.code,
        statusCode: error.statusCode,
      });
    }
    throw error;
  } finally {
    reader.close();
    child.kill();
  }
}

// Serialize automatic and manual renames per thread. A manual rename started during
// generation either runs last or is observed by the generated name's guard.
const titleWrites = new Map<string, Promise<unknown>>();

async function writeThreadName(threadId: string, name: string, canReplace?: (current: string | null) => boolean) {
  const previous = titleWrites.get(threadId);
  const write = async () => withAppServer(async (call) => {
    if (canReplace) {
      const result = await call('thread/read', { threadId, includeTurns: false }) as { thread?: { name?: string | null } };
      if (!result.thread || !canReplace(result.thread.name ?? null)) return false;
    }
    await call('thread/name/set', { threadId, name });
    return true;
  }, process.cwd());
  const operation = previous ? previous.then(write, write) : write();
  titleWrites.set(threadId, operation);
  try {
    return await operation;
  } finally {
    if (titleWrites.get(threadId) === operation) titleWrites.delete(threadId);
  }
}

type QueueRpc = (method: string, params: unknown) => Promise<unknown>;

function queueChanged() {
  return new AppError('The pending message changed. Refresh the queue.', { code: 'TERMINAL_QUEUE_CHANGED', statusCode: 409 });
}

async function readQueue(call: QueueRpc, threadId: string) {
  const items = new Map<string, Record<string, unknown>>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = readObjectRecord(await call('thread/queue/list', { threadId, cursor, limit: 100 }));
    if (!Array.isArray(page?.data)) throw queueChanged();
    for (const entry of page.data) {
      const item = readObjectRecord(entry);
      if (typeof item?.id !== 'string' || items.has(item.id)) throw queueChanged();
      items.set(item.id, item);
    }
    cursor = readOptionalString(page.nextCursor);
    if (cursor && cursors.has(cursor)) throw queueChanged();
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return items;
}

async function deletePending(call: QueueRpc, threadId: string, queuedSubmissionId: string) {
  const result = await call('thread/queue/delete', { threadId, queuedSubmissionId });
  return readObjectRecord(result)?.deleted === true;
}

export const codexAppServer = {
  /** The provider's terminal queue uses the same CLI as the live pane, without resuming its writer. */
  async addQueuedMessage(cwd: string, threadId: string, text: string, requestId: string) {
    return withAppServer(async call => {
      const result = readObjectRecord(await call('thread/queue/add', {
        threadId, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId: requestId,
      }));
      const queued = readObjectRecord(result?.queuedSubmission);
      if (!queued?.id || queued.clientUserMessageId !== requestId) throw new Error('No native queue receipt');
    }, cwd, true);
  },

  /** Re-read the native IDs immediately before a mutation. Never recreate a consumed item. */
  async changeQueuedMessage(cwd: string, threadId: string, id: string, action: 'first' | 'cancel') {
    return withAppServer(async call => {
      const items = await readQueue(call, threadId);
      if (!items.has(id)) return false;
      if (action === 'cancel') return deletePending(call, threadId, id);
      const ids = [...items.keys()];
      if (ids[0] !== id) await call('thread/queue/reorder', {
        threadId, queuedSubmissionIds: [id, ...ids.filter(other => other !== id)],
      });
      return true;
    }, cwd, true);
  },

  /** Sessions service promotes an existing native item with the original, unabridged input.
   * A positive delete receipt is the exclusive claim, even across multiple browsers. */
  async steerQueuedMessage(cwd: string, threadId: string, id: string,
    deliver: (text: string, claim: () => Promise<void>) => Promise<void>) {
    return withAppServer(async call => {
      const item = (await readQueue(call, threadId)).get(id);
      if (!item) throw queueChanged();
      const part = Array.isArray(item.input) && item.input.length === 1 ? readObjectRecord(item.input[0]) : null;
      // CloudCLI attaches files as text references. Do not flatten native media or commands into a paste.
      if (part?.type !== 'text' || typeof part.text !== 'string' || /^[!/]/.test(part.text.trimStart())
        || !Array.isArray(part.text_elements) || part.text_elements.length || typeof item.clientUserMessageId !== 'string'
        || item.responsesapiClientMetadata != null) {
        throw new AppError('This input must stay in the native queue.', { code: 'TERMINAL_QUEUE_UNSUPPORTED', statusCode: 409 });
      }
      let claimedOrder: string[] | undefined;
      try {
        await deliver(part.text, async () => {
          const current = await readQueue(call, threadId);
          if (JSON.stringify(current.get(id)) !== JSON.stringify(item) || !await deletePending(call, threadId, id)) {
            throw queueChanged();
          }
          claimedOrder = [...current.keys()];
        });
        if (!claimedOrder) throw queueChanged();
      } catch (error) {
        if (!claimedOrder) throw error;
        // Only restore if the terminal positively rejected the input before paste.
        // After a paste the text may already be in the composer or the transcript.
        if (error instanceof AppError && readObjectRecord(error.details)?.delivery === 'not-started') {
          const added = readObjectRecord(await call('thread/queue/add', {
            threadId, input: item.input, clientUserMessageId: item.clientUserMessageId,
          }));
          const replacement = readObjectRecord(added?.queuedSubmission)?.id;
          if (typeof replacement === 'string' && claimedOrder.at(-1) !== id) {
            // A concurrent change invalidates the ordering request. Never add the same item twice.
            await call('thread/queue/reorder', {
              threadId, queuedSubmissionIds: claimedOrder.map(key => key === id ? replacement : key),
            });
          }
          throw error;
        }
        throw new AppError('Check the original terminal before sending again.', {
          code: 'TERMINAL_DELIVERY_UNCONFIRMED', statusCode: 409,
        });
      }
    }, cwd, true);
  },

  /** Used by the terminal model picker to load the visible models and supported effort levels for a workspace. */
  listTerminalModels(cwd: string): Promise<ProviderModelOption[]> {
    const cached = terminalModelCatalogs.get(cwd);
    if (cached && cached.expiresAt > Date.now()) return cached.result;

    const result = withAppServer(async (call) => {
      const models = new Map<string, ProviderModelOption>();
      const cursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = readObjectRecord(await call('model/list', { cursor, limit: 100, includeHidden: false }));
        if (!Array.isArray(page?.data)) {
          throw new AppError('Codex returned an invalid model catalog.', { code: 'CODEX_MODEL_CATALOG_UNAVAILABLE', statusCode: 502 });
        }
        for (const entry of page.data) {
          const item = readObjectRecord(entry);
          const value = readOptionalString(item?.model);
          if (!value || item?.hidden === true || models.has(value)) continue;
          const supported = Array.isArray(item?.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [];
          const values = supported.flatMap((entry: unknown) => {
            const effort = readObjectRecord(entry);
            const value = readOptionalString(effort?.reasoningEffort);
            return value ? [{ value, description: readOptionalString(effort?.description) }] : [];
          });
          models.set(value, {
            value,
            label: readOptionalString(item?.displayName) ?? value,
            description: readOptionalString(item?.description),
            ...(values.length ? { effort: { default: readOptionalString(item?.defaultReasoningEffort), values } } : {}),
          });
        }
        cursor = readOptionalString(page.nextCursor);
        if (cursor && cursors.has(cursor)) {
          throw new AppError('Codex returned a repeated model catalog page.', { code: 'CODEX_MODEL_CATALOG_UNAVAILABLE', statusCode: 502 });
        }
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return [...models.values()];
    }, cwd);
    terminalModelCatalogs.set(cwd, { expiresAt: Date.now() + 30_000, result });
    if (terminalModelCatalogs.size > 64) terminalModelCatalogs.delete(terminalModelCatalogs.keys().next().value!);
    void result.catch(() => {
      if (terminalModelCatalogs.get(cwd)?.result === result) terminalModelCatalogs.delete(cwd);
    });
    return result;
  },

  /** Used by codexQuotaService to read the host account's subscription limits. */
  async readAccountRateLimits(): Promise<AccountRateLimits> {
    return withAppServer(async (call) => {
      return await call('account/rateLimits/read', undefined) as AccountRateLimits;
    });
  },

  /** Used by the session service so sidebar renames also change the native Codex name. */
  async setThreadName(threadId: string, name: string): Promise<void> {
    await writeThreadName(threadId, name);
  },

  /** The sidebar summarizer may fill a missing name only if the native thread still permits it. */
  async setGeneratedThreadName(threadId: string, name: string, canReplace: (current: string | null) => boolean) {
    return writeThreadName(threadId, name, canReplace);
  },

  /**
   * Copies a thread into a new one that ends at `lastTurnId`, or copies the
   * whole thread when it is omitted.
   *
   * `lastTurnId` is inclusive of the turn it names, which is the same
   * convention the app's edit anchor uses ("the last row to keep").
   *
   * `cwd` decides the working directory recorded in the copy's `session_meta`,
   * and that field is what the session indexer keys a session's project off —
   * omitting it would file every fork under whatever directory this server
   * happens to be running from.
   */
  async forkThread(input: {
    threadId: string;
    lastTurnId?: string;
    cwd: string;
  }): Promise<CodexThreadFork> {
    return withAppServer(async (call) => {
      // Forks preserve their source. Do not create another exec thread from a
      // legacy non-interactive record; native CLI/IDE forks remain available.
      const original = await call('thread/read', { threadId: input.threadId, includeTurns: false }) as { thread?: { source?: unknown } };
      if (original?.thread?.source !== 'cli' && original?.thread?.source !== 'vscode') {
        throw new AppError('不能新建非交互 Codex 会话；此历史会话的分支请通过原生交互式 CLI 创建。', {
          code: 'CODEX_INTERACTIVE_REQUIRED', statusCode: 409,
        });
      }
      const result = await call('thread/fork', {
        threadId: input.threadId,
        ...(input.lastTurnId ? { lastTurnId: input.lastTurnId } : {}),
        ...(input.cwd ? { cwd: input.cwd } : {}),
      }) as { thread?: { id?: unknown; path?: unknown } } | undefined;

      const threadId = typeof result?.thread?.id === 'string' ? result.thread.id : '';
      const path = typeof result?.thread?.path === 'string' ? result.thread.path : '';
      if (!threadId || !path) {
        throw new AppError('Codex reported a fork without a thread id or transcript path.', {
          code: 'FORK_FAILED',
          statusCode: 502,
        });
      }

      // Confirmed rather than trusted: both callers are about to point a
      // database row at this file, and a row naming a transcript that is not
      // there is a session that can never be opened.
      try {
        await stat(path);
      } catch {
        throw new AppError('Codex reported a fork but wrote no transcript for it.', {
          code: 'FORK_FAILED',
          statusCode: 502,
        });
      }

      return { threadId, path };
    });
  },
};
