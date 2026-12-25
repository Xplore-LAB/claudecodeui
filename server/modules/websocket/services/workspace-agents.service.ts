import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readObjectRecord } from '@/shared/utils.js';
import type { LLMProvider } from '@/shared/types.js';

type AgentCommand = { id: string; label: string; command: string; args: string[]; protocol?: 'acp' };

const BUILT_IN_AGENTS: AgentCommand[] = [
  { id: 'dsh', label: 'DSH', command: 'dsh-tui', args: ['--backend', 'dsh'] },
  { id: 'claude', label: 'Claude Code CLI', command: 'claude', args: [] },
  { id: 'codex', label: 'Codex CLI', command: 'codex', args: ['--no-daemon', '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort=low'] },
  { id: 'opencode', label: 'OpenCode', command: 'opencode', args: [] },
  { id: 'cursor', label: 'Cursor CLI', command: 'cursor-agent', args: [] },
  { id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: [] },
];

function parseAgent(value: unknown): AgentCommand | null {
  const agent = readObjectRecord(value);
  if (!agent) return null;
  const { id, label, command, args = [] } = agent;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id)
    || typeof label !== 'string' || !label.trim() || label.length > 48 || /[\x00-\x1f\x7f]/.test(label)
    || typeof command !== 'string' || !(path.isAbsolute(command) || /^[\w.-]+$/.test(command))
    || !Array.isArray(args) || !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))) return null;
  return { id, label: label.trim(), command, args, ...(agent.protocol === 'acp' ? { protocol: 'acp' } : {}) };
}

function readHostAgents(): AgentCommand[] {
  const file = process.env.CLOUDCLI_WORKSPACE_AGENTS_FILE || path.join(os.homedir(), '.cloudcli', 'workspace-agents.json');
  try {
    const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(data) ? data.flatMap((value) => {
      const agent = parseAgent(value);
      return agent ? [agent] : [];
    }) : [];
  } catch {
    return [];
  }
}

function findExecutable(command: string): string | undefined {
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path');
  const entries = (pathKey ? process.env[pathKey] ?? '' : '').split(path.delimiter);
  const windows = process.platform === 'win32';
  const extensions = windows && !path.extname(command) ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  const candidates = path.isAbsolute(command) ? [command] : entries.filter(path.isAbsolute).map((dir) => path.join(dir, command));
  for (const candidate of candidates) {
    for (const extension of extensions) {
      const executable = candidate + extension;
      try {
        fs.accessSync(executable, windows ? fs.constants.F_OK : fs.constants.X_OK);
        if (fs.statSync(executable).isFile()) return executable;
      } catch { /* Continue through the server's executable search path. */ }
    }
  }
}

function configuredAgents(): Map<string, AgentCommand> {
  return new Map([...BUILT_IN_AGENTS, ...readHostAgents()].map((agent) => [agent.id, agent]));
}

/** Used by the authenticated provider route to list installed agents without exposing their launch arguments. */
export function listWorkspaceAgents(): Array<{ id: string; label: string }> {
  return [...configuredAgents().values()].flatMap(({ id, label, command }) => findExecutable(command) ? [{ id, label }] : []);
}

/** Used by the shell service to resolve registered agent IDs into host-owned executable arguments. */
export function resolveWorkspaceAgent(id: string): AgentCommand | null {
  const agent = configuredAgents().get(id);
  const command = agent && findExecutable(agent.command);
  return agent && command ? { ...agent, command } : null;
}

/** Used by the ACP runtime to resolve a registered conversation agent to its stdio executable. */
export function resolveConversationAgent(id: string): AgentCommand | null {
  const agent = readHostAgents().reverse().find((candidate) => candidate.id === id && candidate.protocol === 'acp')
    ?? (id === 'dsh' ? { id: 'dsh', label: 'DSH', command: 'dsh', args: ['--profile', 'acp'] } : null);
  const command = agent && findExecutable(agent.command);
  return agent && command ? { ...agent, command } : null;
}

/** Used by the provider session picker to list real conversation integrations available on the host. */
export function listConversationAgents(): Array<{ id: string; label: string; provider: LLMProvider }> {
  const entries = new Map<string, { id: string; label: string; provider: LLMProvider }>();
  for (const id of ['codex', 'claude', 'opencode', 'cursor'] as const) {
    const agent = BUILT_IN_AGENTS.find((entry) => entry.id === id);
    if (agent && findExecutable(agent.command)) entries.set(id, { id, label: agent.label.replace(/ CLI$/, ''), provider: id });
  }
  const external = readHostAgents().filter((agent) => agent.protocol === 'acp');
  for (const id of new Set(['dsh', ...external.map((agent) => agent.id)])) {
    const agent = resolveConversationAgent(id);
    if (agent) entries.set(id, { id, label: agent.label, provider: 'acp' });
  }
  return [...entries.values()];
}
