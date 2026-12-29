import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { discoverConversationAgents, resolveConversationAgent, resolveWorkspaceAgent } from '@/modules/websocket/services/workspace-agents.service.js';

test('conversation presets detect only server executables and keep shell commands and custom bindings separate', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'workspace-agents-'));
  const originalPath = process.env.PATH;
  const originalFile = process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE;
  const file = path.join(dir, 'agents.json');
  const ext = process.platform === 'win32' ? '.EXE' : '';
  process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = file;
  process.env.PATH = dir;
  try {
    const expected: Array<[string, string, string[]]> = [
      ['gemini', 'gemini', ['--acp']], ['kimi', 'kimi', ['acp']], ['qwen', 'qwen', ['--acp']],
      ['copilot', 'copilot', ['--acp', '--stdio']], ['kiro', 'kiro-cli', ['acp']],
      ['hermes', 'hermes', ['acp']], ['agy', 'agy', ['acp']], ['openclaw', 'openclaw', ['acp']],
    ];
    const initial = discoverConversationAgents();
    assert.deepEqual(initial.installed, []);
    assert.deepEqual(initial.missing.map(({ id }) => id).sort(), expected.map(([id]) => id).sort());
    for (const [id, command, args] of expected) {
      const executable = path.join(dir, command + ext);
      await writeFile(executable, 'fixture', { mode: 0o700 });
      const resolved = resolveConversationAgent(id);
      assert.equal(resolved?.command, executable);
      assert.deepEqual(resolved?.args, args);
      assert.equal(resolved?.protocol, 'acp');
    }
    assert.deepEqual(resolveWorkspaceAgent('gemini')?.args, []);
    const found = discoverConversationAgents();
    assert.equal(found.installed.length, expected.length);
    assert.deepEqual(found.missing, []);
    assert.ok(found.installed.every((agent) => agent.provider === 'acp' && !('command' in agent) && !('args' in agent)));
    await writeFile(file, JSON.stringify([
      { id: 'gemini', label: 'Private', protocol: 'acp', command: 'absent' },
      { id: 'kimi', label: 'My CLI', protocol: 'acp', command: 'kimi', args: ['custom'] },
      { id: 'qwen', label: 'Terminal only', command: 'qwen' },
    ]));
    assert.equal(resolveConversationAgent('gemini'), null);
    assert.equal(resolveConversationAgent('qwen'), null);
    assert.deepEqual(resolveConversationAgent('kimi')?.args, ['custom']);
    assert.equal(discoverConversationAgents().installed.filter((agent) => agent.id === 'kimi').length, 1);
    assert.equal(JSON.stringify(discoverConversationAgents()).includes('Private'), false);
    assert.equal(resolveConversationAgent('../unregistered'), null);
  } finally {
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
    if (originalFile === undefined) delete process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE;
    else process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE = originalFile;
    await rm(dir, { recursive: true, force: true });
  }
});
