import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parse } from '@iarna/toml';

import { findApplicationRoot, getModuleDirectory, readObjectRecord } from '@/shared/utils.js';

let enabled = false;

/** The provider lifecycle enables idle release only on hosts running the owner resource center. */
export function enableIdleMcp(value: boolean) { enabled = value; }

/** Persistent terminal launches can release known stateless tools without editing the user's global Codex config. */
export function idleMcpCommand(command: string) {
  if (!enabled || process.platform !== 'linux' || !/^(?:exec )?codex --no-daemon(?: |$)/.test(command)) return command;
  const script = path.join(findApplicationRoot(getModuleDirectory(import.meta.url)), 'scripts', 'cloudcli-idle-mcp.py');
  const python = '/usr/bin/python3';
  if (!existsSync(python) || !existsSync(script)) return command;
  try {
    const config = parse(readFileSync(path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'config.toml'), 'utf8'));
    const servers = readObjectRecord(config.mcp_servers);
    const flags: string[] = [];
    for (const name of ['paper-search', 'cloudcli-browser']) {
      const server = readObjectRecord(servers?.[name]);
      if (!server || server.enabled === false || typeof server.command !== 'string' || !path.isAbsolute(server.command)) continue;
      const args = server.args;
      // Never pass environment variables or arbitrary arguments through argv.
      if (!Array.isArray(args) || (name === 'paper-search'
        ? args.length !== 2 || args[0] !== '-m' || args[1] !== 'paper_search_mcp.server' || !/\/python3?$/.test(server.command)
        : args.length !== 1 || typeof args[0] !== 'string' || !args[0].endsWith('/browser-use-mcp.js') || !server.command.endsWith('/node'))) continue;
      const launch = ['-ISu', script, server.command, ...args];
      if (launch.some(s => !/^[\w./@+-]+$/.test(s))) continue;
      const prefix = 'mcp_servers.' + name;
      flags.push("-c '" + prefix + '.command=' + JSON.stringify(python) + "'",
        "-c '" + prefix + '.args=' + JSON.stringify(launch) + "'");
    }
    return flags.length ? command.replace('--no-daemon', '--no-daemon ' + flags.join(' ')) : command;
  } catch { return command; }
}
