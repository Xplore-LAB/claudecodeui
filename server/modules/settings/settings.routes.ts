import express from 'express';

import type {
  AgentModelChannelDraft, AgentModelChannelRequest, ConfigurableModelAgent, DeepSeekAgentModelRequest,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import type { createSettingsService } from './settings.service.js';
import type { createAgentModelsService } from './services/agent-models.service.js';

type AuthenticatedRequest = express.Request & { user?: { id?: number | string } };

function userId(req: express.Request): number {
  return Number((req as AuthenticatedRequest).user?.id);
}

function queryString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isConfigurableAgent(value: unknown): value is ConfigurableModelAgent {
  return value === 'claude' || value === 'openclaw' || value === 'dsh';
}

function validChannelId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9.-]{0,95}$/.test(value);
}

function validOptionalKey(apiKey: unknown): apiKey is string | undefined {
  return apiKey === undefined || (typeof apiKey === 'string' && /^[!-~]{1,512}$/.test(apiKey));
}

function parseAgentModelRequest(body: Record<string, unknown> | undefined): AgentModelChannelRequest | DeepSeekAgentModelRequest {
  const { agents, model, apiKey, channelId } = body ?? {};
  if (!Array.isArray(agents) || agents.length < 1 || agents.length > 3
      || !agents.every(isConfigurableAgent) || new Set(agents).size !== agents.length
      || !validOptionalKey(apiKey)) {
    throw new AppError('Invalid model, Agent selection, or API key.', {
      code: 'INVALID_AGENT_MODEL_CONFIG', statusCode: 400,
    });
  }
  if (validChannelId(channelId)) return { agents, channelId, apiKey };
  if (channelId === undefined && (model === 'deepseek-flash' || model === 'deepseek-v4-pro')) {
    return { agents, model, apiKey };
  }
  throw new AppError('Select a valid model channel.', { code: 'INVALID_AGENT_MODEL_CONFIG', statusCode: 400 });
}

function parseChannelDraft(body: Record<string, unknown> | undefined): AgentModelChannelDraft {
  const { id, presetId, name, model, chatUrl, messagesUrl, apiKey } = body ?? {};
  const optionalUrl = (value: unknown): value is string | undefined =>
    value === undefined || (typeof value === 'string' && value.length <= 2048);
  if ((id !== undefined && !validChannelId(id)) || (presetId !== undefined && !validChannelId(presetId))
      || typeof name !== 'string' || !name.trim() || name.length > 100
      || typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,179}$/.test(model)
      || !optionalUrl(chatUrl) || !optionalUrl(messagesUrl) || !validOptionalKey(apiKey)) {
    throw new AppError('Invalid channel name, model, URL, or key.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
  }
  return { id, presetId, name: name.trim(), model, chatUrl: chatUrl?.trim(), messagesUrl: messagesUrl?.trim(), apiKey };
}

/** Creates thin Settings transport handlers around the application service. */
export function createSettingsRouter(
  service: ReturnType<typeof createSettingsService>,
  agentModels: ReturnType<typeof createAgentModelsService>,
  getHostOwnerId: () => number | undefined,
): express.Router {
  const router = express.Router();
  const respond = (operation: (req: express.Request) => unknown | Promise<unknown>) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try { res.json(await operation(req)); } catch (error) { next(error); }
    };

  router.use('/agent-models', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (userId(req) !== getHostOwnerId()) {
      return next(new AppError('Only the host owner can manage native Agent settings.', {
        code: 'AGENT_MODEL_CONFIG_FORBIDDEN', statusCode: 403,
      }));
    }
    if (req.method === 'POST' && !req.is('application/json')) {
      return next(new AppError('Upload model settings as JSON.', { code: 'INVALID_AGENT_MODEL_CONFIG', statusCode: 400 }));
    }
    return next();
  });
  router.get('/agent-models', respond(() => agentModels.status()));
  router.get('/agent-models/channels', respond(() => agentModels.listChannels()));
  router.post('/agent-models/channels', respond((req) => agentModels.saveChannel(parseChannelDraft(req.body))));
  router.delete('/agent-models/channels/:id', respond((req) => {
    const id = req.params.id;
    if (!validChannelId(id)) throw new AppError('Invalid channel ID.', { code: 'INVALID_MODEL_CHANNEL', statusCode: 400 });
    return agentModels.deleteChannel(id);
  }));
  router.post('/agent-models/test', respond((req) => agentModels.test(parseAgentModelRequest(req.body))));
  router.post('/agent-models/apply', respond((req) => agentModels.apply(parseAgentModelRequest(req.body))));
  router.post('/agent-models/restore', respond((req) => {
    const agent: unknown = req.body?.agent;
    if (!isConfigurableAgent(agent)) {
      throw new AppError('Select a supported Agent.', { code: 'INVALID_AGENT_MODEL_CONFIG', statusCode: 400 });
    }
    return agentModels.restore(agent);
  }));

  router.get('/api-keys', respond((req) => service.listApiKeys(userId(req))));
  router.post('/api-keys', respond((req) => service.createApiKey(userId(req), req.body?.keyName)));
  router.delete('/api-keys/:keyId', respond((req) => service.deleteApiKey(userId(req), Number(req.params.keyId))));
  router.patch('/api-keys/:keyId/toggle', respond((req) => service.toggleApiKey(
    userId(req), Number(req.params.keyId), req.body?.isActive,
  )));
  router.get('/credentials', respond((req) => service.listCredentials(
    userId(req), queryString(req.query.type),
  )));
  router.post('/credentials', respond((req) => service.createCredential(userId(req), req.body ?? {})));
  router.delete('/credentials/:credentialId', respond((req) => service.deleteCredential(
    userId(req), Number(req.params.credentialId),
  )));
  router.patch('/credentials/:credentialId/toggle', respond((req) => service.toggleCredential(
    userId(req), Number(req.params.credentialId), req.body?.isActive,
  )));
  router.get('/notification-preferences', respond((req) => service.getNotificationPreferences(userId(req))));
  router.put('/notification-preferences', respond((req) => service.updateNotificationPreferences(
    userId(req), req.body ?? {},
  )));
  router.get('/push/vapid-public-key', respond(() => service.getVapidPublicKey()));
  router.post('/push/subscribe', respond((req) => service.subscribeToPush(userId(req), req.body ?? {})));
  router.post('/push/unsubscribe', respond((req) => service.unsubscribeFromPush(
    userId(req), req.body?.endpoint,
  )));
  return router;
}
