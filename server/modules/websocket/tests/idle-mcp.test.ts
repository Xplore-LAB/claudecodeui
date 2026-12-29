import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { enableIdleMcp, idleMcpCommand } from '@/modules/websocket/services/idle-mcp.service.js';

test('idle MCP launch preserves native settings and wraps only known stateless servers', { skip: process.platform !== 'linux' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'idle-launch-'));
  const previous = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = dir;
    const launch = 'exec codex --no-daemon resume "existing"';
    await writeFile(path.join(dir, 'config.toml'), `
[mcp_servers.paper-search]
command="/bin/python3"
args=["-m","paper_search_mcp.server"]
[mcp_servers.paper-search.env]
EXAMPLE="do-not-forward"
[mcp_servers.cloudcli-browser]
command="/usr/bin/node"
args=["/tools/browser-use-mcp.js"]
[mcp_servers.other]
command="/other"
`);
    assert.equal(idleMcpCommand(launch), launch);
    enableIdleMcp(true);
    const command = idleMcpCommand(launch);
    assert.match(command, /paper-search\.args/);
    assert.match(command, /cloudcli-browser\.args/);
    assert.match(command, /resume "existing"$/);
    assert.doesNotMatch(command, /do-not-forward|mcp_servers\.other/);
    assert.equal(idleMcpCommand('codex resume'), 'codex resume');
  } finally {
    enableIdleMcp(false);
    if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
