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

// Conversation adapters use stdio. Only the server may supply commands or arguments.
const ACP_AGENTS: AgentCommand[] = [
  { id: 'dsh', label: 'DSH', command: 'dsh', args: ['--profile', 'acp'] },
  { id: 'agy', label: 'Antigravity', command: 'agy', args: ['acp'] },
  { id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: ['--acp'] },
  { id: 'copilot', label: 'GitHub Copilot CLI', command: 'copilot', args: ['--acp', '--stdio'] },
  { id: 'kimi', label: 'Kimi Code CLI', command: 'kimi', args: ['acp'] },
  { id: 'qwen', label: 'Qwen Code', command: 'qwen', args: ['--acp'] },
  { id: 'kiro', label: 'Kiro CLI', command: 'kiro-cli', args: ['acp'] },
  { id: 'hermes', label: 'Hermes Agent', command: 'hermes', args: ['acp'] },
  { id: 'openclaw', label: 'OpenClaw', command: 'openclaw', args: ['acp'] },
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

function conversationCommands(): Map<string, AgentCommand> {
  const commands = new Map(ACP_AGENTS.map((agent) => [agent.id, agent]));
  for (const agent of readHostAgents()) {
    // An explicit host binding wins even when unavailable. Never launch a different binary as a fallback.
    if (agent.protocol === 'acp') commands.set(agent.id, agent);
    else commands.delete(agent.id);
  }
  return commands;
}

/** Used by the ACP runtime to resolve a registered conversation agent to its stdio executable. */
export function resolveConversationAgent(id: string): AgentCommand | null {
  const agent = conversationCommands().get(id);
  const command = agent && findExecutable(agent.command);
  return agent && command ? { ...agent, protocol: 'acp', command } : null;
}

/** The workspace picker can show missing built-ins without exposing private registrations or launch arguments. */
export function discoverConversationAgents() {
  const entries = new Map<string, { id: string; label: string; provider: LLMProvider }>();
  const missing: Array<{ id: string; label: string }> = [];
  for (const id of ['codex', 'claude', 'opencode', 'cursor'] as const) {
    const agent = BUILT_IN_AGENTS.find((entry) => entry.id === id);
    if (agent && findExecutable(agent.command)) entries.set(id, { id, label: agent.label.replace(/ CLI$/, ''), provider: id });
  }
  for (const agent of conversationCommands().values()) {
    const { id, label } = agent;
    if (findExecutable(agent.command)) entries.set(id, { id, label, provider: 'acp' });
    else if (ACP_AGENTS.includes(agent) && id !== 'dsh') missing.push({ id, label });
  }
  return { installed: [...entries.values()], missing };
}

/** Used by provider status and model discovery for installed conversation integrations. */
export function listConversationAgents() {
  return discoverConversationAgents().installed;
}
