import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { buildPersistentTerminalLaunch, readAgentTerminalModel, reconnectCodexTerminal, sendAgentTerminalMessage } from '@/modules/websocket/services/persistent-terminal.service.js';

test('chat submits Chinese multiline prompts once to the retained process, serialized across devices', async () => {
  const socket = `chat-test-${randomUUID()}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-chat-'));
  const sessionId = randomUUID();
  const input = { projectPath: root, provider: 'codex', sessionId };
  const script = path.join(root, 'receiver.py');
  await writeFile(script, `import os, tty, json
tty.setraw(0)
os.write(1, b'\\x1b[?2004h')
open('ready', 'w').close()
pending = b''
while True:
    char = os.read(0, 1)
    if char == b'\\r':
        with open('received.jsonl', 'a') as out:
            out.write(json.dumps(pending.decode('utf-8'), ensure_ascii=False) + '\\n')
        pending = b''
    else:
        pending += char
`);
  const launch = buildPersistentTerminalLaunch({
    key: JSON.stringify([root, 'codex', sessionId, '']), cwd: root,
    command: `exec python3 -u ${script}`, cols: 80, rows: 24,
    restart: false, environment: { PATH: process.env.PATH || '' },
  });
  const args = [...launch.args];
  args[1] = socket;
  args.splice(3, 0, '-d');
  const name = args[args.indexOf('-s') + 1];
  const pid = () => execFileSync('tmux', ['-L', socket, 'display-message', '-p', '-t', name, '#{pane_pid}'], { encoding: 'utf8' }).trim();
  const message = '继续研究\n引号 \' \" $() ` ; 均为原文';
  try {
    await assert.rejects(sendAgentTerminalMessage({ ...input, message, requestId: 'first' }, socket), { code: 'TERMINAL_INPUT_FAILED' });
    execFileSync('tmux', args, { stdio: 'ignore' });
    for (let i = 0; i < 60; i++) {
      if (await readFile(path.join(root, 'ready')).then(() => true, () => false)) break;
      await delay(25);
    }
    const originalPid = pid();
    await Promise.all([
      sendAgentTerminalMessage({ ...input, message, requestId: 'first' }, socket),
      sendAgentTerminalMessage({ ...input, message, requestId: 'first' }, socket),
      sendAgentTerminalMessage({ ...input, message: '第二台设备', requestId: 'second' }, socket),
    ]);
    let rows: string[] = [];
    for (let i = 0; i < 40; i++) {
      const content = await readFile(path.join(root, 'received.jsonl'), 'utf8').catch(() => '');
      rows = content.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as string);
      if (rows.length >= 2) break;
      await delay(25);
    }
    assert.deepEqual(rows, [`\x1b[200~${message}\x1b[201~`, '\x1b[200~第二台设备\x1b[201~']);
    assert.equal(pid(), originalPid, 'sending must keep the original process');
    await assert.rejects(sendAgentTerminalMessage({ ...input, message: 'different', requestId: 'first' }, socket), { code: 'TERMINAL_REQUEST_CONFLICT' });
    await assert.rejects(sendAgentTerminalMessage({ ...input, message: '\x1bmalicious', requestId: 'control' }, socket), { code: 'INVALID_TERMINAL_MESSAGE' });
    await assert.rejects(sendAgentTerminalMessage({ ...input, message: 'x'.repeat(32001), requestId: 'oversize' }, socket), { code: 'INVALID_TERMINAL_MESSAGE' });
    await assert.rejects(sendAgentTerminalMessage({ ...input, sessionId: 'missing', message: 'hello', requestId: 'missing' }, socket), { code: 'TERMINAL_INPUT_FAILED' });
    assert.equal(execFileSync('tmux', ['-L', socket, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).trim(), name);
  } finally {
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* already exited */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('a new Codex pane accepts the alternate prompt marker before the first submission', async () => {
  const socket = `chat-startup-test-${randomUUID()}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-chat-startup-'));
  const sessionId = randomUUID();
  const script = path.join(root, 'receiver.py');
  await writeFile(script, `import os, time, tty
os.write(1, b'Starting Codex\\r\\n')
while not os.path.exists('open-composer'):
    time.sleep(0.02)
tty.setraw(0)
os.write(1, '\\x1b[?2004h» '.encode('utf-8'))
received = b''
while not received.endswith(b'\\r'):
    received += os.read(0, 1)
with open('received', 'wb') as output:
    output.write(received)
time.sleep(10)
`);
  const launch = buildPersistentTerminalLaunch({
    key: JSON.stringify([root, 'codex', sessionId, '']), cwd: root,
    command: `exec python3 -u ${script}`, cols: 80, rows: 24,
    restart: false, environment: { PATH: process.env.PATH || '' },
  });
  const args = [...launch.args];
  args[1] = socket;
  args.splice(3, 0, '-d');
  try {
    execFileSync('tmux', args, { stdio: 'ignore' });
    let settled = false;
    const message = '首条消息\n直接从聊天页发送';
    const delivery = sendAgentTerminalMessage({
      projectPath: root, provider: 'codex', sessionId, message, requestId: 'first', waitForCodexPrompt: true,
    }, socket).finally(() => { settled = true; });
    try {
      await delay(250);
      assert.equal(settled, false, 'the live pane is not yet ready to accept input');
    } finally {
      await writeFile(path.join(root, 'open-composer'), '');
      await delivery;
    }
    let received = '';
    for (let i = 0; i < 40 && !received; i++) {
      received = await readFile(path.join(root, 'received'), 'utf8').catch(() => '');
      if (!received) await delay(25);
    }
    assert.equal(received, `\x1b[200~${message}\x1b[201~\r`);
  } finally {
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* already exited */ }
    await rm(root, { recursive: true, force: true });
  }
});

test('steering in a short pane checks the pasted tail and never presses Enter on a replacement prompt', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-queue-steer-'));
  const original = process.env.PATH;
  const fixture = path.join(root, 'pane');
  try {
    await writeFile(path.join(root, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = fs.readFileSync(file, 'utf8');
const [command, ...args] = process.argv.slice(4);
if (command === 'display-message') {
  if (args.at(-1) === '#{pane_dead}') console.log('0');
  else if (args.at(-1) === '#{cursor_x} #{cursor_y}') console.log('2 2');
  else console.log(state === 'empty' ? 'codex 2 2 20' : 'codex 6 3 20');
}
if (command === 'capture-pane') {
  const bar = '─'.repeat(20);
  const lines = ['Working (esc to interrupt)', bar, '› '];
  if (state !== 'empty') {
    lines[2] += 'first line';
    lines.push(state === 'review' ? 'Trust this folder? Trust and continue' : '  ' + state);
  }
  console.log([...lines,bar].join('\\n'));
}
if (command === 'paste-buffer') fs.writeFileSync(file, 'tail');
if (command === 'send-keys') fs.appendFileSync(file, ':' + args.at(-1));
`, { mode: 0o700 });
    process.env.PATH = [root, original].join(path.delimiter);
    for (const state of ['tail', 'unrelated', 'review']) {
      await writeFile(fixture, 'empty');
      let claimed = false;
      const result = sendAgentTerminalMessage({
        projectPath: root, provider: 'codex', sessionId: randomUUID(), requestId: randomUUID(),
        message: 'first line\ntail', waitForCodexPrompt: true, followUp: 'steer',
        queuedSteer: {
          claim: async () => { assert.equal(await readFile(fixture, 'utf8'), 'empty'); claimed = true; },
          verifyTurn: async () => {
            assert.equal(claimed, true);
            assert.equal(await readFile(fixture, 'utf8'), 'tail');
            await writeFile(fixture, state);
          },
        },
      });
      if (state === 'tail') await result;
      else await assert.rejects(result, { code: 'TERMINAL_DELIVERY_UNCONFIRMED' });
      assert.equal(await readFile(fixture, 'utf8'), state === 'tail' ? 'tail:Enter' : state);
    }
  } finally {
    if (original === undefined) delete process.env.PATH;
    else process.env.PATH = original;
    await rm(root, { recursive: true, force: true });
  }
});

test('Codex account handoff refuses native drafts and resumes the same id without sending a prompt', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-handoff-'));
  const previousPath = process.env.PATH;
  const fixture = path.join(directory, 'state.json');
  const writeState = (phase: string) => writeFile(fixture, JSON.stringify({ phase }));
  try {
    await writeFile(path.join(directory, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [operation, ...args] = process.argv.slice(4);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (operation === 'has-session') process.exit(state.phase === 'exited' ? 1 : 0);
if (operation === 'display-message') {
  if (args.at(-1) === '#{cursor_y}') console.log('0');
  else if (args.at(-1) === '#{pane_current_command}') console.log('codex');
  else console.log(state.phase === 'draft' ? 'codex 3 0 80 24 1' : 'codex 2 0 80 24 1');
} else if (operation === 'capture-pane') {
  const prefix = state.phase === 'exit-typed' ? '› /exit' : '› \\x1b[2mplaceholder';
  const footer = state.phase === 'research' ? 'GPT-6.3-Astra persistent · Q2\\n  Main [default]\\n  ∞ Persistent' : 'GPT-6-Luna medium · project';
  console.log(prefix + '\\n  ' + footer);
} else if (operation === 'send-keys') {
  const key = args.at(-1);
  if (key === '/exit') state.phase = 'exit-typed';
  else if (key === 'Enter' && state.phase === 'exit-typed') state.phase = 'exited';
  else process.exit(1);
  save();
} else if (operation === 'new-session') {
  console.log('$12');
  state.phase = 'resumed';
  state.launch = args.at(-1);
  save();
} else process.exit(1);
`, { mode: 0o700 });
    process.env.PATH = [directory, previousPath].filter(Boolean).join(path.delimiter);
    const input = { projectPath: directory, sessionId: randomUUID(), nativeId: randomUUID() };
    await writeState('research');
    const live = await readAgentTerminalModel(input.projectPath, input.sessionId);
    assert.equal(live?.model, 'gpt-6.3-astra');
    assert.equal(live?.effort, 'persistent');
    await writeState('draft');
    await assert.rejects(reconnectCodexTerminal(input, async () => {
      assert.fail('an occupied terminal must not switch');
    }), { code: 'CODEX_ACCOUNT_TERMINAL_BUSY' });

    await writeState('idle');
    const selected = await reconnectCodexTerminal(input, async (reconnect, validate) => {
      await validate();
      await reconnect();
      return 'second';
    });
    assert.equal(selected, 'second');
    const state = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(state.phase, 'resumed');
    assert.match(state.launch, new RegExp(`codex --no-daemon resume "${input.nativeId}" -m gpt-6-luna -c model_reasoning_effort=medium`));
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex account handoff forwards proxy env vars and handles node wrapper, combined dim ANSI, and /exit hints', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-handoff-proxy-'));
  const previousPath = process.env.PATH;
  const previousHttpsProxy = process.env.HTTPS_PROXY;
  const previousNodeProxy = process.env.NODE_USE_ENV_PROXY;
  const fixture = path.join(directory, 'state.json');
  try {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7890';
    process.env.NODE_USE_ENV_PROXY = '1';
    await writeFile(fixture, JSON.stringify({ phase: 'idle' }));
    await writeFile(path.join(directory, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [operation, ...args] = process.argv.slice(4);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (operation === 'has-session') process.exit(state.phase === 'exited' ? 1 : 0);
if (operation === 'display-message') {
  if (args.at(-1) === '#{cursor_y}') console.log('0');
  else if (args.at(-1) === '#{pane_current_command}') console.log('node');
  else console.log('node 2 0 80 24 1');
} else if (operation === 'capture-pane') {
  const prefix = state.phase === 'exit-typed' ? '› /exit   Exit Codex' : '› \\x1b[0;2mAsk Codex';
  console.log(prefix);
} else if (operation === 'send-keys') {
  const key = args.at(-1);
  if (key === '/exit') state.phase = 'exit-typed';
  else if (key === 'Enter' && state.phase === 'exit-typed') state.phase = 'exited';
  else process.exit(1);
  save();
} else if (operation === 'new-session') {
  console.log('$12');
  state.phase = 'resumed';
  state.launch = args.at(-1);
  save();
} else process.exit(1);
`, { mode: 0o700 });
    process.env.PATH = [directory, previousPath].filter(Boolean).join(path.delimiter);
    const input = { projectPath: directory, sessionId: randomUUID(), nativeId: randomUUID() };
    await reconnectCodexTerminal(input, async (reconnect, validate) => {
      await validate();
      await reconnect();
      return 'ok';
    });
    const state = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(state.phase, 'resumed');
    assert.match(state.launch, /HTTPS_PROXY=http:\/\/127\.0\.0\.1:7890/);
    assert.match(state.launch, /NODE_USE_ENV_PROXY=1/);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    if (previousHttpsProxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = previousHttpsProxy;
    if (previousNodeProxy === undefined) delete process.env.NODE_USE_ENV_PROXY;
    else process.env.NODE_USE_ENV_PROXY = previousNodeProxy;
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex account handoff recovers stuck panes when forced or when a previous /exit draft was left behind', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-handoff-force-'));
  const previousPath = process.env.PATH;
  const fixture = path.join(directory, 'state.json');
  try {
    await writeFile(fixture, JSON.stringify({ phase: 'stuck-draft', killed: false }));
    await writeFile(path.join(directory, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [operation, ...args] = process.argv.slice(4);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (operation === 'has-session') process.exit(state.phase === 'exited' ? 1 : 0);
if (operation === 'display-message') {
  if (args.at(-1) === '#{pane_current_command}') console.log('codex');
  else console.log(state.phase === 'resumed' ? 'codex 2 0 80 24 2 0' : 'codex 9 0 80 24 1 0');
} else if (operation === 'capture-pane') {
  console.log(state.phase === 'resumed' ? '› \\x1b[2mAsk Codex' : '› stuck text');
} else if (operation === 'kill-session') {
  state.phase = 'exited';
  state.killed = true;
  save();
} else if (operation === 'new-session') {
  console.log('$12');
  state.phase = 'resumed';
  save();
} else process.exit(1);
`, { mode: 0o700 });
    process.env.PATH = [directory, previousPath].filter(Boolean).join(path.delimiter);
    const input = { projectPath: directory, sessionId: randomUUID(), nativeId: randomUUID(), force: true };
    await reconnectCodexTerminal(input, async (reconnect, validate) => {
      await validate();
      await reconnect();
      return 'forced';
    });
    const state = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(state.killed, true);
    assert.equal(state.phase, 'resumed');
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex account handoff automatically sends r when the resumed TUI briefly reports a writer lock', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-handoff-lock-'));
  const previousPath = process.env.PATH;
  const fixture = path.join(directory, 'state.json');
  try {
    await writeFile(fixture, JSON.stringify({ phase: 'idle', retries: 0 }));
    await writeFile(path.join(directory, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [operation, ...args] = process.argv.slice(4);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (operation === 'has-session') process.exit(state.phase === 'exited' ? 1 : 0);
if (operation === 'display-message') {
  if (args.at(-1) === '#{cursor_y}') console.log('0');
  else if (args.at(-1) === '#{pane_current_command}') console.log('codex');
  else console.log('codex 2 0 80 24 1 0');
} else if (operation === 'capture-pane') {
  if (state.phase === 'exit-typed') console.log('› /exit');
  else if (state.phase === 'locked') console.log('  🔒  This conversation is open in another app    r to retry\\n      Close it there and press R to continue here.');
  else console.log('› \\x1b[2mAsk Codex');
} else if (operation === 'send-keys') {
  const key = args.at(-1);
  if (key === '/exit') state.phase = 'exit-typed';
  else if (key === 'Enter' && state.phase === 'exit-typed') state.phase = 'exited';
  else if (key === 'r' && state.phase === 'locked') { state.retries += 1; state.phase = 'resumed'; }
  else process.exit(1);
  save();
} else if (operation === 'new-session') {
  console.log('$12');
  state.phase = 'locked';
  save();
} else process.exit(1);
`, { mode: 0o700 });
    process.env.PATH = [directory, previousPath].filter(Boolean).join(path.delimiter);
    const input = { projectPath: directory, sessionId: randomUUID(), nativeId: randomUUID() };
    await reconnectCodexTerminal(input, async (reconnect, validate) => {
      await validate();
      await reconnect();
      return 'unlocked';
    });
    const state = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(state.phase, 'resumed');
    assert.equal(state.retries, 1);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex account handoff falls back without -m when the previous model is unavailable and cleans up before retry', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'codex-terminal-handoff-model-fallback-'));
  const previousPath = process.env.PATH;
  const fixture = path.join(directory, 'state.json');
  try {
    await writeFile(fixture, JSON.stringify({ phase: 'idle', launches: [], kills: [], rejectFallback: true }));
    await writeFile(path.join(directory, 'tmux'), `#!${process.execPath}
const fs = require('node:fs');
const file = ${JSON.stringify(fixture)};
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const [operation, ...args] = process.argv.slice(4);
const save = () => fs.writeFileSync(file, JSON.stringify(state));
if (operation === 'has-session') process.exit(state.phase === 'exited' ? 1 : 0);
if (operation === 'display-message') {
  if (args.at(-1) === '#{cursor_y}') console.log('0');
  else if (args.at(-1) === '#{pane_current_command}') console.log('codex');
  else console.log('codex 2 0 80 24 1 0');
} else if (operation === 'capture-pane') {
  if (state.phase === 'exited') process.exit(1);
  if (state.phase === 'exit-typed') console.log('› /exit');
  else if (state.phase === 'model-rejected') console.log("■ Model 'gpt-6-pro-only' is unavailable.");
  else console.log('› \\x1b[2mAsk Codex\\n  GPT-6-Pro-Only high · project');
} else if (operation === 'send-keys') {
  const key = args.at(-1);
  if (key === '/exit') state.phase = 'exit-typed';
  else if (key === 'Enter' && state.phase === 'exit-typed') state.phase = 'exited';
  else process.exit(1);
  save();
} else if (operation === 'kill-session') {
  state.kills.push(args.at(-1));
  state.phase = 'exited';
  save();
} else if (operation === 'new-session') {
  console.log('$12');
  const cmd = args.at(-1);
  state.launches.push(cmd);
  state.phase = (cmd.includes('-m gpt-6-pro-only') || state.rejectFallback) ? 'model-rejected' : 'resumed';
  save();
} else process.exit(1);
`, { mode: 0o700 });
    process.env.PATH = [directory, previousPath].filter(Boolean).join(path.delimiter);
    const input = { projectPath: directory, sessionId: randomUUID(), nativeId: randomUUID() };
    await assert.rejects(reconnectCodexTerminal(input, async (reconnect, validate, stop) => {
      await validate();
      await stop();
      await reconnect();
    }), { code: 'CODEX_ACCOUNT_RECONNECT_FAILED' });
    const failed = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(failed.phase, 'exited');
    assert.deepEqual(failed.kills, ['$12', '$12']);
    assert.equal(failed.launches.length, 2);
    assert.match(failed.launches[0], /-m gpt-6-pro-only/);
    assert.doesNotMatch(failed.launches[1], /-m /);

    await writeFile(fixture, JSON.stringify({ ...failed, rejectFallback: false }));
    await reconnectCodexTerminal(input, async (reconnect, validate, stop) => {
      await validate();
      await stop();
      await reconnect();
    });
    const resumed = JSON.parse(await readFile(fixture, 'utf8'));
    assert.equal(resumed.phase, 'resumed');
    assert.equal(resumed.launches.length, 3);
    assert.match(resumed.launches[2], new RegExp(`resume "${input.nativeId}"`));
    assert.deepEqual(resumed.kills, failed.kills);
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});

test('sending to an idle Codex thread resumes its original ID once after an outside writer releases it', async () => {
  const socket = `chat-resume-test-${randomUUID()}`;
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-resume-'));
  const priorPath = process.env.PATH;
  const priorHome = process.env.CODEX_HOME;
  const sessionId = randomUUID();
  const nativeId = randomUUID();
  const lockDir = path.join(root, 'thread-writer-locks');
  await mkdir(lockDir);
  const lock = path.join(lockDir, `${nativeId}.lock`);
  const cmd = path.join(root, 'codex');
  await writeFile(cmd, `#!/usr/bin/env python3
import json, os, sys, tty
tty.setraw(0)
with open('launches', 'a') as file:
    file.write(json.dumps(sys.argv[1:]) + '\\n')
os.write(1, b'This conversation is open in another app: r to retry')
assert os.read(0, 1) == b'r'
os.write(1, b'\x1b[2J\x1b[H')
os.write(1, '\\x1b[?2004h› '.encode('utf-8'))
buffer = b''
while not buffer.endswith(b'\\r'):
    buffer += os.read(0, 1)
with open('received', 'wb') as file:
    file.write(buffer)
while True:
    os.read(0, 1)
`, { mode: 0o700 });
  process.env.PATH = [root, priorPath].filter(Boolean).join(path.delimiter);
  process.env.CODEX_HOME = root;
  const blocker = spawn('flock', ['--no-fork', lock, 'sh', '-c', 'printf held; cat >/dev/null'], {
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const input = {
    projectPath: root, provider: 'codex', sessionId, codexThreadToResume: nativeId,
    message: '在原终端继续\n保留换行', requestId: 'same-request', waitForCodexPrompt: true,
  };
  try {
    await once(blocker.stdout, 'data');
    await assert.rejects(sendAgentTerminalMessage(input, socket), { code: 'CODEX_THREAD_OCCUPIED' });
    await assert.rejects(readFile(path.join(root, 'launches')), { code: 'ENOENT' });
    const exited = once(blocker, 'exit');
    blocker.stdin.end();
    await exited;

    await Promise.all([sendAgentTerminalMessage(input, socket), sendAgentTerminalMessage(input, socket)]);
    let received = '';
    for (let attempt = 0; attempt < 40 && !received; attempt += 1) {
      received = await readFile(path.join(root, 'received'), 'utf8').catch(() => '');
      if (!received) await delay(25);
    }
    assert.equal(received, `\x1b[200~${input.message}\x1b[201~\r`);
    const launches = (await readFile(path.join(root, 'launches'), 'utf8')).trim().split('\n').map(row => JSON.parse(row));
    assert.deepEqual(launches, [['--no-daemon', 'resume', nativeId]]);
  } finally {
    blocker.stdin.end();
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* No pane was started. */ }
    if (priorPath === undefined) delete process.env.PATH; else process.env.PATH = priorPath;
    if (priorHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = priorHome;
    await rm(root, { recursive: true, force: true });
  }
});
