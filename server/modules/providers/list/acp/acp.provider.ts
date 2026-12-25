import { AbstractProvider } from '@/modules/providers/shared/base/abstract.provider.js';
import {
  acpRuntime,
  acpSessions,
  getAcpCurrentActiveModel,
  getAcpSupportedModels,
} from '@/modules/providers/list/acp/acp-runtime.provider.js';
import { listConversationAgents } from '@/modules/websocket/index.js';
import type { IProviderMcp, IProviderSkills } from '@/shared/interfaces.js';
import { AppError } from '@/shared/utils.js';

const unavailable = async (): Promise<never> => {
  throw new AppError('Configure this integration on the agent server.', { code: 'ACP_MANAGED_BY_AGENT', statusCode: 400 });
};

/** Registered as the shared provider for host-configured ACP conversation agents. */
export class AcpProvider extends AbstractProvider {
  readonly runtime = acpRuntime;
  readonly sessions = acpSessions;
  readonly sessionSynchronizer = { synchronize: async () => 0, synchronizeFile: async () => null };
  readonly models = {
    getSupportedModels: getAcpSupportedModels,
    getCurrentActiveModel: getAcpCurrentActiveModel,
  };
  readonly auth = {
    getStatus: async () => ({ provider: 'acp' as const, installed: listConversationAgents().some((agent) => agent.provider === 'acp'),
      authenticated: false, email: null, method: null }),
  };
  readonly skills: IProviderSkills = { listSkills: async () => [], addSkills: unavailable, removeSkill: unavailable };
  readonly mcp: IProviderMcp = { listServers: async () => ({ user: [], local: [], project: [] }),
    listServersForScope: async () => [], upsertServer: unavailable, removeServer: unavailable };

  constructor() { super('acp'); }
}
