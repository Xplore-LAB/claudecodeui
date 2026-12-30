import { createHash, randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { idleMcpCommand } from '@/modules/websocket/services/idle-mcp.service.js';
import type { TerminalSubmission } from '@/shared/types.js';
import { AppError, normalizeTerminalMessage, readObjectRecord } from '@/shared/utils.js';

// Serialize pastes per retained terminal: two devices must not interleave text
// and Enter. Receipts suppress duplicate submissions after network retries.
const terminalInputs = new Map<string, Promise<void>>();
const reconnectingTerminals = new Set<string>();
const inputReceipts = new Map<string, { message: string; result: Promise<void>; expiresAt: number }>();
// The most recent confirmed submission bridges the gap before the CLI records
// its next turn. Execution state itself must still come from the transcript.
const latestSubmissions = new Map<string, number>();
const runTmux = promisify(execFile);
const CODEX_COMPOSER_PROMPT = /^[ \t]*[›»](?:[ \t]|$)/m;
const TERMINAL_MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,119}$/;
const TERMINAL_REASONING_EFFORT = /^[a-z][a-z0-9_-]{0,31}$/;
const ANSI_STYLE = /\x1b\[[0-9;:]*m/g;
const ANSI_DIM_STYLE = /\x1b\[(?:[0-9;]*;)?2(?:;[0-9;]*)?m/;
const PERSISTENT_INHERITED_ENV_KEYS = [
  'http_proxy',
  'https_proxy',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'all_proxy',
  'ALL_PROXY',
  'no_proxy',
  'NO_PROXY',
  'NODE_USE_ENV_PROXY',
  'CODEX_HOME',
  'TERM',
  'COLORTERM',
] as const;

function isCodexForegroundProcess(program: string): boolean {
  return program === 'codex' || program === 'node';
}

function isEmptyCodexComposerLine(rawLine: string): boolean {
  const clean = rawLine.replace(ANSI_STYLE, '');
  if (!CODEX_COMPOSER_PROMPT.test(clean)) return false;
  const afterPrompt = clean.replace(CODEX_COMPOSER_PROMPT, '').trim();
  // Idle Codex composers render either blank text or dim placeholder text.
  return afterPrompt === '' || ANSI_DIM_STYLE.test(rawLine);
}

// A multiline paste can push "tab to queue" off a short pane. Accept that layout
// only when both composer borders, the active status and the pasted tail agree.
function isExpandedSteerComposer(lines: string[], row: number, message: string) {
  const border = /^─{12,}$/;
  if (!border.test(lines[row + 1] ?? '') || lines.slice(row + 2).some(line => line.trim())) return false;
  let start = row;
  while (start > 0 && !border.test(lines[start - 1])) start--;
  if (!start || start === row || !CODEX_COMPOSER_PROMPT.test(lines[start])) return false;
  const status = lines.slice(0, start - 1).filter(line => line.trim()).at(-1);
  const tail = lines[row].trim();
  return !!status && /esc to interrupt/i.test(status) && tail.length > 0 && message.endsWith(tail);
}

const CODEX_LOCKED_CONVERSATION = /This conversation is open in another app/i;
const NATIVE_CODEX_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function occupiedCodexThread(): AppError {
  return new AppError('The original Codex conversation is open in another process.', {
    code: 'CODEX_THREAD_OCCUPIED', statusCode: 409, details: { delivery: 'not-started' },
  });
}
const CODEX_MODEL_UNAVAILABLE = /(?:model ['"`]?[^\n'"`]+['"`]? is unavailable|unsupported model|model not found|does not exist or you do not have access)/i;

function getThreadWriterLockPath(nativeId: string): string {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'thread-writer-locks', `${nativeId}.lock`);
}

async function isThreadWriterLockFree(nativeId: string): Promise<boolean> {
  const lockPath = getThreadWriterLockPath(nativeId);
  if (!existsSync(lockPath)) return true;
  try {
    await runTmux('flock', ['-n', lockPath, 'true'], { timeout: 500 });
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException & { code?: number | string }).code;
    // Exit status 1 means flock could not acquire the lock; missing flock binary falls back gracefully.
    return code === 'ENOENT';
  }
}

async function signalProcessTree(pid: number, signal: 'SIGTERM' | 'SIGKILL'): Promise<void> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  await runTmux('pkill', [`-${signal === 'SIGKILL' ? 'KILL' : 'TERM'}`, '-P', String(pid)], { timeout: 1000 }).catch(() => {});
  try {
    process.kill(pid, signal);
  } catch {
    // Process already exited.
  }
}

async function waitForThreadWriterLockRelease(nativeId: string, oldPidText?: string): Promise<void> {
  if (await isThreadWriterLockFree(nativeId)) return;

  const oldPid = oldPidText ? Number.parseInt(oldPidText, 10) : NaN;
  const start = performance.now();
  let sentTerm = false;
  let sentKill = false;
  while (performance.now() - start < 2500) {
    if (await isThreadWriterLockFree(nativeId)) return;
    const elapsed = performance.now() - start;
    if (!sentTerm && elapsed >= 600 && Number.isSafeInteger(oldPid) && oldPid > 1) {
      sentTerm = true;
      await signalProcessTree(oldPid, 'SIGTERM');
    } else if (!sentKill && elapsed >= 1500 && Number.isSafeInteger(oldPid) && oldPid > 1) {
      sentKill = true;
      await signalProcessTree(oldPid, 'SIGKILL');
    }
    await delay(100);
  }

  if (await isThreadWriterLockFree(nativeId)) return;

  // If the lock is still held after our pane exited, the shared background codex app-server daemon
  // may still keep this thread loaded (thread_unload_delay_secs). Restarting the daemon drops stale locks.
  const codexEnv = {
    ...process.env,
    PATH: [path.join(os.homedir(), '.npm-global', 'bin'), process.env.PATH].filter(Boolean).join(path.delimiter),
  };
  await runTmux('codex', ['app-server', 'daemon', 'restart'], { timeout: 8000, env: codexEnv }).catch(() => {});

  const postDaemonDeadline = performance.now() + 2500;
  while (performance.now() < postDaemonDeadline) {
    if (await isThreadWriterLockFree(nativeId)) return;
    await delay(100);
  }
}

function requireCodexStartupReview(screen: string): void {
  const visible = screen.replace(ANSI_STYLE, '');
  if (/Trust this folder\?/i.test(visible) && /Trust and continue/i.test(visible)) {
    throw new AppError('Open the Codex terminal to review the folder trust prompt.', {
      code: 'CODEX_FOLDER_TRUST_REQUIRED', statusCode: 409, details: { delivery: 'not-started' },
    });
  }
}

async function waitForCodexPrompt(socket: string, pane: string, nativeId?: string): Promise<void> {
  // A live pane can still be initializing. Wait for the first input prompt
  // before pasting anything, including when Codex uses its inline layout.
  const deadline = performance.now() + 8000;
  let emptySince: number | null = null;
  let retriedLockDialog = false;
  do {
    const [screen, cursorPosition] = await Promise.all([
      runTmux('tmux', ['-L', socket, 'capture-pane', '-e', '-p', '-t', pane], { timeout: 1000 }),
      runTmux('tmux', ['-L', socket, 'display-message', '-p', '-t', pane, '#{cursor_x} #{cursor_y}'], { timeout: 1000 }),
    ]);
    requireCodexStartupReview(screen.stdout);
    if (CODEX_LOCKED_CONVERSATION.test(screen.stdout)) {
      if (!nativeId || !retriedLockDialog && !await isThreadWriterLockFree(nativeId)) {
        throw occupiedCodexThread();
      }
      if (!retriedLockDialog) {
        await runTmux('tmux', ['-L', socket, 'send-keys', '-t', pane, 'r'], { timeout: 1000 });
        retriedLockDialog = true;
      }
      emptySince = null;
      await delay(100);
      continue;
    }
    const [column, row] = cursorPosition.stdout.trim().split(' ');
    const currentLine = screen.stdout.split('\n')[Number(row)] ?? '';
    if (column === '2' && isEmptyCodexComposerLine(currentLine)) {
      emptySince ??= performance.now();
      if (performance.now() - emptySince >= 400) return;
    } else {
      emptySince = null;
    }
    await delay(100);
  } while (performance.now() < deadline);

  throw new AppError('Codex has not opened its input prompt yet. Your message was not sent. Try again when Codex is ready.', {
    code: 'TERMINAL_INPUT_FAILED', statusCode: 409, details: { delivery: 'not-started' },
  });
}

/** Reads the latest native Codex command block and status from the retained pane. */
export async function readAgentTerminalSnapshot(projectPath: string, sessionId: string) {
  const pane = `=${agentTerminalName(projectPath, 'codex', sessionId)}:0.0`;
  try {
    const { stdout } = await runTmux('tmux', ['-L', 'cloudcli', 'capture-pane', '-p', '-J', '-t', pane], { timeout: 1000 });
    const lines = stdout.trimEnd().split('\n');
    const footer = lines.slice(-4).join('\n');
    const match = footer.match(/^[ \t]*([a-z0-9][a-z0-9._:/+-]*) (none|minimal|low|medium|high|xhigh|max|ultra|persistent)\s+·(?:\s|$)/im);
    const modelSelection = match ? {
      model: /^gpt-/i.test(match[1]) ? match[1].toLowerCase() : match[1],
      effort: match[2].toLowerCase(), observedAt: Date.now(),
    } : undefined;
    // Read command cells only. Never include composer text, trust dialogs, or the whole terminal screen.
    const start = lines.length - 1 - [...lines].reverse().findIndex((line) => /^\s*[•·●◦⠁-⣿] (?:Running|Ran|Exploring|Explored)\b/.test(line));
    const block = start < lines.length ? [lines[start]] : [];
    for (let index = start + 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (!/^ {2}└ |^ {4}\S/.test(line)) break;
      block.push(line);
    }
    const outputPreview = block.length ? [block[0], ...block.slice(1).slice(-20)].map((line) => line.slice(0, 240)) : undefined;
    return { modelSelection, outputPreview };
  } catch {
    return undefined;
  }
}

/** Reads the model without sending terminal input. */
export async function readAgentTerminalModel(projectPath: string, sessionId: string) {
  return (await readAgentTerminalSnapshot(projectPath, sessionId))?.modelSelection;
}

/** Used by the providers activity reader to distinguish delivered input from a started AI turn. */
export function getAgentTerminalSubmission(projectPath: string, provider: string, sessionId: string, socket = 'cloudcli'): number | null {
  const name = agentTerminalName(projectPath, provider, sessionId);
  return latestSubmissions.get(`${socket}:${name}`) ?? null;
}

/** Used by the providers session service to submit chat text to the existing agent. */
export function sendAgentTerminalMessage(input: TerminalSubmission, socket = 'cloudcli'): Promise<void> {
  return sendAgentTerminalInput(input, socket);
}

/** Sends the native cancel key to the retained agent pane without closing it. */
export async function interruptAgentTerminal(projectPath: string, provider: string, sessionId: string): Promise<void> {
  const pane = `=${agentTerminalName(projectPath, provider, sessionId)}:0.0`;
  try {
    await runTmux('tmux', ['-L', 'cloudcli', 'send-keys', '-t', pane, 'Escape'], { timeout: 1000 });
  } catch {
    throw new AppError('Could not interrupt the terminal turn.', { code: 'TERMINAL_INTERRUPT_FAILED', statusCode: 409 });
  }
}

/** Used by the providers session service to apply a session-only Codex model change and wait for the CLI's confirmation. */
export function switchAgentTerminalModel(
  input: Pick<TerminalSubmission, 'projectPath' | 'sessionId'> & { model: string; effort?: string }, socket = 'cloudcli',
): Promise<void> {
  if (!TERMINAL_MODEL_ID.test(input.model)) {
    throw new AppError('Invalid Codex model ID.', { code: 'INVALID_TERMINAL_MODEL', statusCode: 400 });
  }
  if (input.effort && !TERMINAL_REASONING_EFFORT.test(input.effort)) {
    throw new AppError('Invalid Codex reasoning effort.', { code: 'INVALID_EFFORT', statusCode: 400 });
  }
  // Submit model and effort as one native operation so the next turn cannot see a partial change.
  const message = `/model ${input.model}${input.effort ? ` --reasoning=${input.effort}` : ''}`;
  return sendAgentTerminalInput({ ...input, provider: 'codex', message, requestId: randomUUID() }, socket, input);
}

/** Lets the providers service stop an idle native session, swap credentials, and reconnect under its input lock. */
export async function reconnectCodexTerminal<T>(
  input: { projectPath: string; sessionId: string; nativeId: string; force?: boolean },
  activate: (reconnect: () => Promise<void>, validate: () => Promise<void>, stop: () => Promise<void>) => Promise<T>,
): Promise<T> {
  if (!NATIVE_CODEX_ID.test(input.nativeId)) {
    throw new AppError('The native Codex conversation is unavailable.', { code: 'CODEX_ACCOUNT_NATIVE_REQUIRED', statusCode: 409 });
  }
  const key = JSON.stringify([path.resolve(input.projectPath), 'codex', input.sessionId, '']);
  const name = terminalName(key);
  const pane = `=${name}:0.0`;
  const queueKey = `cloudcli:${name}`;
  const busy = () => new AppError('Wait for the turn to finish and clear any native terminal draft before switching accounts.', {
    code: 'CODEX_ACCOUNT_TERMINAL_BUSY', statusCode: 409,
  });
  if (terminalInputs.has(queueKey)) throw busy();
  const tmux = async (...args: string[]) => (await runTmux('tmux', ['-L', 'cloudcli', ...args], { timeout: 2000 })).stdout;
  const exists = () => tmux('has-session', '-t', `=${name}`).then(() => true, () => false);
  const idlePane = async () => {
    if (!await exists()) return null;
    const rawInfo = (await tmux('display-message', '-p', '-t', pane,
      '#{pane_current_command} #{cursor_x} #{cursor_y} #{pane_width} #{pane_height} #{pane_pid} #{pane_dead}')).trim().split(' ');
    const [program, column, row, cols, rows, pid, dead] = rawInfo;
    const dimensions = { cols: Number(cols) || 80, rows: Number(rows) || 24, pid, needsKill: false };
    if (input.force || dead === '1') {
      return { ...dimensions, needsKill: true };
    }
    const prompt = (await tmux('capture-pane', '-e', '-p', '-t', pane)).split('\n')[Number(row)] ?? '';
    const cleanPrompt = prompt.replace(ANSI_STYLE, '');
    const leftoverExit = CODEX_COMPOSER_PROMPT.test(cleanPrompt)
      && /^\/exit(?:\s|$)/.test(cleanPrompt.replace(CODEX_COMPOSER_PROMPT, '').trim());
    if (leftoverExit) {
      return { ...dimensions, needsKill: true };
    }
    if (!isCodexForegroundProcess(program) || column !== '2' || !isEmptyCodexComposerLine(prompt)) throw busy();
    return dimensions;
  };
  const operation = Promise.resolve().then(async () => {
    const previous = await idlePane();
    const model = await readAgentTerminalModel(input.projectPath, input.sessionId);
    const validate = async () => {
      if (input.force) {
        return await exists() ? { cols: previous?.cols ?? 80, rows: previous?.rows ?? 24, pid: previous?.pid ?? '', needsKill: true } : null;
      }
      const currentPane = await idlePane();
      if (currentPane?.pid !== previous?.pid) throw busy();
      return currentPane;
    };
    let stopped = false;
    let savedDimensions = { cols: previous?.cols ?? 80, rows: previous?.rows ?? 24 };
    const stop = async () => {
      if (stopped) return;
      const current = await validate();
      if (current) {
        savedDimensions = { cols: current.cols, rows: current.rows };
        if (!current.needsKill) {
          await tmux('send-keys', '-l', '-t', pane, '/exit');
          const renderDeadline = performance.now() + 1500;
          let exitRendered = false;
          while (performance.now() < renderDeadline) {
            await delay(100);
            const row = Number((await tmux('display-message', '-p', '-t', pane, '#{cursor_y}')).trim());
            const lines = (await tmux('capture-pane', '-p', '-t', pane)).split('\n');
            const candidateLines = [lines[row] ?? '', ...lines.slice(-10)];
            exitRendered = candidateLines.some((line) => {
              if (!CODEX_COMPOSER_PROMPT.test(line)) return false;
              const typed = line.trimEnd().replace(CODEX_COMPOSER_PROMPT, '').trim();
              return typed === '/exit' || typed.startsWith('/exit ');
            });
            if (exitRendered) break;
          }
          if (exitRendered) {
            await tmux('send-keys', '-t', pane, 'Enter');
            const firstEnterDeadline = performance.now() + 2000;
            while (await exists() && performance.now() < firstEnterDeadline) {
              await delay(100);
            }
            // If the slash-command completion popup absorbed the first Enter, confirm once more.
            if (await exists()) {
              await tmux('send-keys', '-t', pane, 'Enter').catch(() => {});
            }
            const exitDeadline = performance.now() + 4000;
            while (await exists() && performance.now() < exitDeadline) {
              await delay(100);
            }
          }
        }
        // Terminate cleanly if forced, recovering a stuck/dead pane, or /exit did not close it in time.
        if (await exists()) {
          await tmux('kill-session', '-t', `=${name}`).catch(() => {});
          const killDeadline = performance.now() + 2000;
          while (await exists() && performance.now() < killDeadline) {
            await delay(100);
          }
        }
        if (await exists()) throw new Error('Codex did not exit');
      }
      // Wait for the previous Codex child process (or shared daemon) to release the thread writer lock
      // before auth.json is swapped and the resumed session launches.
      await waitForThreadWriterLockRelease(input.nativeId, current?.pid);
      stopped = true;
    };

    const launchAndWait = async (flags: string, timeoutMs: number): Promise<boolean> => {
      const environment: Record<string, string> = {
        PATH: [path.join(os.homedir(), '.npm-global', 'bin'), process.env.PATH].filter(Boolean).join(path.delimiter),
        CODEX_INTERNAL_ORIGINATOR_OVERRIDE: `cloudcli-terminal:${input.sessionId}`,
        ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
      };
      const launch = buildPersistentTerminalLaunch({
        key, cwd: input.projectPath, command: `exec codex --no-daemon resume "${input.nativeId}"${flags}`,
        cols: savedDimensions.cols, rows: savedDimensions.rows, restart: false, environment,
      });
      // Keep tmux's session ID so a failed launch can only clean up its own pane.
      const launchId = (await tmux('new-session', '-d', '-P', '-F', '#{session_id}', ...launch.args.slice(4))).trim();
      if (!/^\$\d+$/.test(launchId)) throw new Error('Could not identify the resumed tmux session');
      const launchPane = `${launchId}:0.0`;
      const launchExists = () => tmux('has-session', '-t', launchId).then(() => true, () => false);
      let ready = false;
      try {
        const deadline = performance.now() + timeoutMs;
        let lastLockRetryAt = 0;
        do {
          if (!await launchExists()) return false;
          const screen = await tmux('capture-pane', '-e', '-p', '-t', launchPane);
          const cleanScreen = screen.replace(ANSI_STYLE, '');
          if (CODEX_MODEL_UNAVAILABLE.test(cleanScreen)) return false;

          if (CODEX_LOCKED_CONVERSATION.test(cleanScreen)) {
            if (performance.now() - lastLockRetryAt >= 1200) {
              lastLockRetryAt = performance.now();
              await tmux('send-keys', '-t', launchPane, 'r').catch(() => {});
            }
          } else {
            const prompt = screen.trimEnd().split('\n').slice(-8).some((line) => isEmptyCodexComposerLine(line));
            const foreground = (await tmux('display-message', '-p', '-t', launchPane, '#{pane_current_command}')).trim();
            if (prompt && isCodexForegroundProcess(foreground)) {
              ready = true;
              return true;
            }
          }
          await delay(150);
        } while (performance.now() < deadline);
        return false;
      } finally {
        if (!ready && await launchExists()) {
          await tmux('kill-session', '-t', launchId);
        }
      }
    };

    return activate(async () => {
      try {
        await stop();
        const modelFlags = model && TERMINAL_MODEL_ID.test(model.model) && TERMINAL_REASONING_EFFORT.test(model.effort)
          ? ` -m ${model.model} -c model_reasoning_effort=${model.effort}` : '';
        if (await launchAndWait(modelFlags, modelFlags ? 15_000 : 20_000)) {
          return;
        }
        // If resuming with the previous account's model failed (e.g. cross-plan mismatch),
        // retry once without forcing -m so Codex falls back to the new account's default model.
        if (modelFlags) {
          await waitForThreadWriterLockRelease(input.nativeId);
          if (await launchAndWait('', 15_000)) {
            return;
          }
        }
        throw new Error('The resumed Codex terminal did not open its input prompt');
      } catch (error) {
        console.warn('[codex-account] Terminal reconnect failed:', error);
        throw new AppError('The server account changed, but this conversation could not reconnect. Try reconnecting this account.', {
          code: 'CODEX_ACCOUNT_RECONNECT_FAILED', statusCode: 409,
        });
      }
    }, async () => { await validate(); }, async () => {
      try {
        await stop();
      } catch (error) {
        if (error instanceof AppError) throw error;
        console.warn('[codex-account] Stopping previous Codex terminal failed:', error);
        throw new AppError('Could not stop the active Codex terminal before switching accounts.', {
          code: 'CODEX_ACCOUNT_TERMINAL_BUSY', statusCode: 409,
        });
      }
    });
  });
  const lock = operation.then(() => {}, () => {});
  reconnectingTerminals.add(queueKey);
  terminalInputs.set(queueKey, lock);
  try {
    return await operation;
  } finally {
    reconnectingTerminals.delete(queueKey);
    if (terminalInputs.get(queueKey) === lock) terminalInputs.delete(queueKey);
  }
}

async function resumeCodexPane(input: Pick<TerminalSubmission, 'sessionId' | 'projectPath'>, nativeId: string, socket: string, model?: { model: string; effort?: string }): Promise<void> {
  if (!NATIVE_CODEX_ID.test(nativeId)) {
    throw new AppError('The native Codex conversation ID is unavailable.', {
      code: 'TERMINAL_INPUT_FAILED', statusCode: 409, details: { delivery: 'not-started' },
    });
  }
  // Never close an external writer or fall back to a new conversation.
  if (!await isThreadWriterLockFree(nativeId)) throw occupiedCodexThread();

  const cwd = path.resolve(input.projectPath);
  const { args } = buildPersistentTerminalLaunch({
    key: JSON.stringify([cwd, 'codex', input.sessionId, '']),
    command: `exec codex --no-daemon resume "${nativeId}"`
      + (model && TERMINAL_MODEL_ID.test(model.model) ? ` -m ${model.model}` : '')
      + (model?.effort && TERMINAL_REASONING_EFFORT.test(model.effort) ? ` -c model_reasoning_effort=${model.effort}` : ''),
    cwd, cols: 100, rows: 30, restart: false,
    environment: {
      PATH: [process.env.PATH, path.join(os.homedir(), '.npm-global', 'bin')].filter(Boolean).join(path.delimiter),
      CODEX_INTERNAL_ORIGINATOR_OVERRIDE: `cloudcli-terminal:${input.sessionId}`,
      TERM: 'xterm-256color',
    },
  }, { socket, detached: true });
  await runTmux('tmux', args, { timeout: 3000 });
}

async function sendAgentTerminalInput(input: TerminalSubmission, socket: string, selection?: { model: string; effort?: string }): Promise<void> {
  const message = normalizeTerminalMessage(input.message, input.requestId);
  const name = agentTerminalName(input.projectPath, input.provider, input.sessionId);
  const pane = `=${name}:0.0`;
  const queueKey = `${socket}:${name}`;
  const receiptKey = `${queueKey}:${input.requestId}`;
  for (const [key, receipt] of inputReceipts) {
    if (receipt.expiresAt < Date.now()) inputReceipts.delete(key);
  }
  const existing = inputReceipts.get(receiptKey);
  if (existing) {
    if (existing.message !== message) throw new AppError('Request id already used for another message.', { code: 'TERMINAL_REQUEST_CONFLICT', statusCode: 409 });
    return existing.result;
  }
  if (reconnectingTerminals.has(queueKey)) {
    throw new AppError('The Codex session is reconnecting. Wait and send again.', {
      code: 'TERMINAL_INPUT_FAILED', statusCode: 409, details: { delivery: 'not-started' },
    });
  }
  const result = (terminalInputs.get(queueKey) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const buffer = `chat-${randomUUID()}`;
    let pasteAttempted = false;
    const run = (args: string[], text?: string) => execFileSync('tmux', ['-L', socket, ...args], {
      input: text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 3000,
    });
    const capture = (...flags: string[]) => run(['capture-pane', '-p', ...flags, '-t', pane]);
    const cursor = () => run(['display-message', '-p', '-t', pane,
      '#{pane_current_command} #{cursor_x} #{cursor_y} #{pane_width}']).trim().split(' ');
    const modelResults = () => {
      const screen = capture('-J', '-S', '-100').replace(/\s+/g, ' ');
      return {
        confirmed: Array.from(screen.matchAll(/• Model changed to ([\w.:/+\-]+)(?: ([\w-]+))? for this session only\b/g))
          .filter((match) => match[1] === selection?.model && (!selection.effort || match[2] === selection.effort)).length,
        unavailable: screen.split(`■ Model '${selection?.model}' is unavailable.`).length - 1,
      };
    };
    try {
      const paneState = () => run(['display-message', '-p', '-t', pane, '#{pane_dead}']).trim();
      let dead: string;
      try {
        dead = paneState();
      } catch (error) {
        if (input.followUp || input.provider !== 'codex' || !input.codexThreadToResume) throw error;
        await resumeCodexPane(input, input.codexThreadToResume, socket);
        dead = paneState();
      }
      if (dead !== '0') throw new Error('Terminal exited');
      if (input.waitForCodexPrompt) await waitForCodexPrompt(socket, pane, input.codexThreadToResume);
      if (input.followUp === 'steer') {
        const [program, , row] = cursor();
        const lines = capture().split('\n');
        if (!isCodexForegroundProcess(program) || !lines.slice(0, Number(row)).some(line => /esc to interrupt/i.test(line))) {
          throw new AppError('This turn is no longer accepting input.', {
            code: 'TERMINAL_TURN_CHANGED', statusCode: 409, details: { delivery: 'not-started' },
          });
        }
      }
      let before = { confirmed: 0, unavailable: 0 };
      if (selection) {
        const [program, column, row, width] = cursor();
        const screen = capture('-e');
        requireCodexStartupReview(screen);
        const prompt = screen.split('\n')[Number(row)] ?? '';
        // Codex renders the empty composer text dimmed, with the cursor immediately after its prompt marker.
        const longestToken = Math.max(...message.split(' ').map((token) => token.length));
        if (program !== 'codex' || column !== '2' || Number(width) < longestToken + 4
          || !CODEX_COMPOSER_PROMPT.test(prompt.replace(ANSI_STYLE, '')) || !prompt.includes('\x1b[2m')) {
          throw new AppError('Codex must be idle with an empty terminal input to switch models.', {
            code: 'TERMINAL_MODEL_NOT_READY', statusCode: 409,
          });
        }
        before = modelResults();
      }
      const submittedAt = Date.now();
      run(['load-buffer', '-b', buffer, '-'], message);
      if (input.queuedSteer) {
        // Waits for a free composer or another device must not remove a pending message.
        await input.queuedSteer.claim();
        const [program, column, row] = cursor();
        const lines = capture('-e').split('\n');
        if (!isCodexForegroundProcess(program) || column !== '2' || !isEmptyCodexComposerLine(lines[Number(row)] ?? '')
          || !lines.slice(0, Number(row)).some(line => /esc to interrupt/i.test(line.replace(ANSI_STYLE, '')))) {
          throw new AppError('The composer changed before pasting.', {
            code: 'TERMINAL_TURN_CHANGED', statusCode: 409, details: { delivery: 'not-started' },
          });
        }
      }
      pasteAttempted = true;
      run(['paste-buffer', '-d', '-p', '-r', '-b', buffer, '-t', pane]);
      // Let the CLI process bracketed paste before Enter. This also preserves
      // multiline prompts instead of submitting each line separately.
      await delay(input.waitForCodexPrompt ? 600 : 100);
      if (selection) {
        const lastRow = Number(cursor()[2]);
        const lines = capture().split('\n').slice(0, lastRow + 1);
        // The CLI wraps a long command onto indented continuation lines on narrow displays.
        let firstRow = lines.length - 1;
        while (firstRow >= 0 && !CODEX_COMPOSER_PROMPT.test(lines[firstRow])) firstRow -= 1;
        const renderedCommand = lines.slice(firstRow).map((line) => line.trim()).join(' ').trimEnd();
        if (firstRow < 0 || renderedCommand.replace(CODEX_COMPOSER_PROMPT, '') !== message) {
          throw new AppError('Codex did not recognize the model command in its composer.', {
            code: 'TERMINAL_MODEL_NOT_CONFIRMED', statusCode: 409,
          });
        }
      }
      if (input.waitForCodexPrompt || selection) {
        await input.queuedSteer?.verifyTurn();
        // A startup or thread-lock dialog can arrive after the initial prompt.
        // Never press Enter into it on behalf of a browser submit.
        const screen = capture();
        requireCodexStartupReview(screen);
        if (CODEX_LOCKED_CONVERSATION.test(screen)) throw occupiedCodexThread();
        if (input.followUp === 'steer') {
          // A prompt or an approval may have replaced the running turn while
          // pasting. Require evidence of the active composer before Enter.
          const [program, , row] = cursor();
          const lines = screen.split('\n');
          const footer = lines.slice(Number(row) + 1).join(' ');
          if (!isCodexForegroundProcess(program) || (!/tab to queue/i.test(footer)
            && !(input.queuedSteer && isExpandedSteerComposer(lines, Number(row), message)))) {
            throw new Error('Steering prompt changed after paste');
          }
        }
      }
      run(['send-keys', '-t', pane, 'Enter']);
      if (selection) {
        const deadline = performance.now() + 5000;
        do {
          const after = modelResults();
          if (after.confirmed > before.confirmed) return;
          if (after.unavailable > before.unavailable) {
            throw new AppError('This model is unavailable in the current Codex session.', {
              code: 'TERMINAL_MODEL_UNAVAILABLE', statusCode: 409,
            });
          }
          await delay(100);
        } while (performance.now() < deadline);
        throw new AppError('Codex did not confirm the model change.', {
          code: 'TERMINAL_MODEL_NOT_CONFIRMED', statusCode: 409,
        });
      }
      latestSubmissions.set(queueKey, submittedAt);
      if (latestSubmissions.size > 2000) latestSubmissions.delete(latestSubmissions.keys().next().value!);
    } catch (error) {
      // Startup/lock errors can also appear after a paste. The queue must not
      // treat their usual "not-started" hint as permission to send a second copy.
      if (input.queuedSteer && pasteAttempted) {
        throw new AppError('Verify the terminal after pasting.', { code: 'TERMINAL_DELIVERY_UNCONFIRMED', statusCode: 409 });
      }
      if (error instanceof AppError) throw error;
      throw new AppError('Could not send to the existing terminal. Open the terminal to check its state.', {
        code: 'TERMINAL_INPUT_FAILED', statusCode: 409, details: { delivery: pasteAttempted ? 'unknown' : 'not-started' },
      });
    } finally {
      try { run(['delete-buffer', '-b', buffer]); } catch { /* paste-buffer already deleted it. */ }
    }
  });
  terminalInputs.set(queueKey, result);
  inputReceipts.set(receiptKey, { message, result, expiresAt: Date.now() + 5 * 60_000 });
  try {
    await result;
  } catch (error) {
    if (error instanceof AppError && readObjectRecord(error.details)?.delivery === 'not-started' && inputReceipts.get(receiptKey)?.result === result) {
      inputReceipts.delete(receiptKey);
    }
    throw error;
  } finally {
    if (terminalInputs.get(queueKey) === result) terminalInputs.delete(queueKey);
  }
}

function terminalName(key: string): string {
  return `agent-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

/** Providers use the exact server-side hash to join resource samples to indexed sessions. */
export function agentTerminalName(projectPath: string, provider: string, sessionId: string): string {
  return terminalName(JSON.stringify([path.resolve(projectPath), provider, sessionId, '']));
}

/** Gives the providers activity poll a snapshot of live agent panes from one tmux query. */
export async function readActiveAgentTerminalLookup(socket = 'cloudcli') {
  try {
    const { stdout } = await runTmux('tmux', ['-L', socket, 'list-panes', '-a', '-F',
      '#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_dead}'], { timeout: 1000 });
    const liveNames = new Set<string>();
    for (const line of stdout.split('\n')) {
      const [name, window, pane, dead] = line.split('\t');
      if (window === '0' && pane === '0' && dead === '0' && /^agent-[a-f0-9]{24}$/.test(name)) {
        liveNames.add(name);
      }
    }
    return liveNames.size
      ? (projectPath: string, provider: string, sessionId: string) => liveNames.has(agentTerminalName(projectPath, provider, sessionId))
      : null;
  } catch {
    // A missing socket or tmux binary is normal on hosts without retained terminals.
    return null;
  }
}

/** Used by the providers dispatcher to prevent SDK turns from competing with a live agent terminal. */
export function isAgentTerminalActive(projectPath: string, provider: string, sessionId: string): boolean {
  try {
    const name = agentTerminalName(projectPath, provider, sessionId);
    // Keep SDK sends from taking ownership during the brief tmux handoff.
    if (reconnectingTerminals.has(`cloudcli:${name}`)) return true;
    execFileSync('tmux', ['-L', 'cloudcli', 'has-session', '-t', `=${name}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Used by shell-websocket to attach clients to a terminal owned by the independent tmux service. */
export function buildPersistentTerminalLaunch(input: {
  key: string;
  command: string;
  cwd: string;
  cols: number;
  rows: number;
  restart: boolean;
  environment: Record<string, string>;
}, { socket = 'cloudcli', detached = false }: { socket?: string; detached?: boolean } = {}): { args: string[]; attachCommand: string } {
  const sessionName = terminalName(input.key);
  if (input.restart) {
    const exists = (() => {
      try {
        execFileSync('tmux', ['-L', socket, 'has-session', '-t', `=${sessionName}`], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    })();
    if (exists) execFileSync('tmux', ['-L', socket, 'kill-session', '-t', `=${sessionName}`]);
  }
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  // The persistent tmux server does not inherit CloudCLI's service proxy env; forward it explicitly.
  const mergedEnvironment: Record<string, string> = {};
  for (const envKey of PERSISTENT_INHERITED_ENV_KEYS) {
    const value = process.env[envKey];
    if (value) mergedEnvironment[envKey] = value;
  }
  Object.assign(mergedEnvironment, input.environment);
  const environment = Object.entries(mergedEnvironment).map(([key, value]) => quote(`${key}=${value}`)).join(' ');
  // new-session -A is atomic: another browser or a service restart attaches
  // instead of creating a competing agent. The tmux daemon owns the process.
  const launch = input.environment.CODEX_INTERNAL_ORIGINATOR_OVERRIDE?.startsWith('cloudcli-terminal:')
    ? idleMcpCommand(input.command) : input.command;
  const command = `exec env ${environment} bash -c ${quote(launch)}`;
  return {
    args: ['-L', socket, 'new-session', ...(detached ? ['-d'] : []), '-A', '-s', sessionName,
      '-c', input.cwd, '-x', String(input.cols), '-y', String(input.rows), command],
    attachCommand: `tmux -L ${socket} attach-session -t ${sessionName}`,
  };
}

/** Providers serialize sleep and resume with pastes and account switches. Never force an exit or touch another writer. */
export async function manageCodexPane(input: {
  projectPath: string; sessionId: string; nativeId: string;
  sleepPid?: number; validate: () => Promise<void>;
  model?: { model: string; effort?: string };
}) {
  const name = agentTerminalName(input.projectPath, 'codex', input.sessionId);
  const key = 'cloudcli:' + name;
  const pane = '=' + name + ':0.0';
  const blocked = () => new AppError('The original terminal is busy or could not be verified.', {
    code: 'TERMINAL_PROTECTED', statusCode: 409,
  });
  if (terminalInputs.has(key) || !NATIVE_CODEX_ID.test(input.nativeId)) throw blocked();
  const tmux = async (...args: string[]) => (await runTmux('tmux', ['-L', 'cloudcli', ...args], { timeout: 2000 })).stdout;
  const operation = Promise.resolve().then(async () => {
    if (!input.sleepPid) {
      await input.validate();
      await resumeCodexPane(input, input.nativeId, 'cloudcli', input.model);
      await waitForCodexPrompt('cloudcli', pane, input.nativeId);
      return;
    }
    // The active cursor must be at the start of an empty, single-line composer. A
    // detached pane alone says nothing about ongoing work, dialogs or drafts.
    const format = '#{pane_pid} #{pane_id} #{session_attached} #{pane_current_command} #{cursor_x} #{cursor_y} #{pane_height} #{pane_in_mode} #{session_windows} #{window_panes}';
    const info = (await tmux('display-message', '-p', '-t', pane, format)).trim();
    const [pid, target, attached, program, x, y, height, mode, windows, panes] = info.split(' ');
    if (Number(pid) !== input.sleepPid || !/^%\d+$/.test(target) || attached !== '0' || program !== 'codex'
      || mode !== '0' || windows !== '1' || panes !== '1' || x !== '2' || Number(height) - Number(y) > 6) throw blocked();
    const raw = await tmux('capture-pane', '-ep', '-t', target);
    const lines = raw.split('\n');
    const prompt = lines[Number(y)] ?? '';
    const footer = lines.slice(Number(y) + 1).join('\n').replace(ANSI_STYLE, '');
    if (!isEmptyCodexComposerLine(prompt) || /esc to interrupt|tab to queue|background terminal|running in background|queued message/i.test(raw.slice(-1500))
      || !/^[ ─]*$/.test(footer.split('\n')[0]) || CODEX_LOCKED_CONVERSATION.test(raw)) throw blocked();
    await input.validate();
    if ((await tmux('display-message', '-p', '-t', target, format)).trim() !== info
      || await tmux('capture-pane', '-ep', '-t', target) !== raw) throw blocked();
    // Native EOF twice requests a clean close without typing a command, pressing
    // Enter, sending an interrupt or killing a tmux session on timeout.
    await tmux('if-shell', '-t', target, '-F', '#{==:#{session_attached},0}',
      'send-keys -t ' + target + ' C-d C-d');
    for (let i = 0; i < 40; i++) {
      await delay(125);
      const gone = await tmux('has-session', '-t', '=' + name).then(() => false,
        (e: { code?: number }) => e.code === 1);
      if (gone && await isThreadWriterLockFree(input.nativeId)) return;
    }
    throw blocked();
  });
  const lock = operation.catch(() => {});
  terminalInputs.set(key, lock);
  reconnectingTerminals.add(key);
  try { await operation; }
  finally {
    reconnectingTerminals.delete(key);
    if (terminalInputs.get(key) === lock) terminalInputs.delete(key);
  }
}
