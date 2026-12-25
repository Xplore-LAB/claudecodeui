import { useEffect, useState } from 'react';
import { Plus, Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import type { AgentModelChannel, AgentModelChannelDraft, ConfigurableModelAgent } from '@/shared/types';
import { Button, Input } from '@/shared/ui';

type AgentModelStatus = {
  agent: ConfigurableModelAgent;
  installed: boolean;
  model: string | null;
  canRestore: boolean;
  issue: string | null;
};
type HostModelStatus = { hostname: string; agents: AgentModelStatus[] };
type ModelLibrary = { channels: AgentModelChannel[]; presets: AgentModelChannel[] };
type ModelAction = 'test' | 'apply' | 'restore';
type ActionResult = { agent: ConfigurableModelAgent; ok: boolean; error?: string; httpStatus?: number };

const AGENT_NAME = { claude: 'Claude Code', openclaw: 'OpenClaw', dsh: 'DSH (Web)' } as const;
const EMPTY_CHANNEL: AgentModelChannelDraft = { name: '', model: '', chatUrl: '', messagesUrl: '' };

function compatible(channel: AgentModelChannel | undefined, agent: ConfigurableModelAgent) {
  return !!(channel?.messagesUrl || (agent !== 'claude' && channel?.chatUrl));
}

function ModelChannelForm({ draft, busy, onChange, onSave, onCancel }: {
  draft: AgentModelChannelDraft; busy: boolean;
  onChange: (next: AgentModelChannelDraft) => void; onSave: () => void; onCancel: () => void;
}) {
  const { t } = useTranslation('settings');
  const canSave = draft.name.trim() && draft.model.trim() && (draft.chatUrl?.trim() || draft.messagesUrl?.trim());
  return (
    <form onSubmit={(event) => { event.preventDefault(); onSave(); }} className="space-y-3 rounded-xl border border-border p-4">
      <h4 className="text-sm font-semibold">{t(draft.id ? 'agentModels.editChannel' : 'agentModels.addChannel')}</h4>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span>{t('agentModels.channelName')}</span>
          <Input value={draft.name} onChange={(event) => onChange({ ...draft, name: event.target.value })} required maxLength={100} disabled={busy} />
        </label>
        <label className="space-y-1 text-sm">
          <span>{t('agentModels.modelId')}</span>
          <Input value={draft.model} onChange={(event) => onChange({ ...draft, model: event.target.value })}
            readOnly={!!draft.presetId} placeholder="vendor/model-id" required maxLength={180} disabled={busy} />
        </label>
      </div>
      <label className="block space-y-1 text-sm">
        <span>{t('agentModels.chatUrl')}</span>
        <Input value={draft.chatUrl ?? ''} onChange={(event) => onChange({ ...draft, chatUrl: event.target.value })}
          type="url" readOnly={!!draft.presetId} placeholder="https://api.example.com/v1" maxLength={2048} disabled={busy} />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{t('agentModels.messagesUrl')}</span>
        <Input value={draft.messagesUrl ?? ''} onChange={(event) => onChange({ ...draft, messagesUrl: event.target.value })}
          type="url" readOnly={!!draft.presetId} placeholder="https://api.example.com/anthropic" maxLength={2048} disabled={busy} />
      </label>
      {!draft.presetId && <p className="text-xs text-muted-foreground">{t('agentModels.urlHint')}</p>}
      <label className="block space-y-1 text-sm">
        <span>{t('agentModels.key')}</span>
        <Input value={draft.apiKey ?? ''} onChange={(event) => onChange({ ...draft, apiKey: event.target.value })}
          type="password" autoComplete="off" disabled={busy} maxLength={512}
          placeholder={t(draft.id || draft.presetId ? 'agentModels.reuseKey' : 'agentModels.enterKey')} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !canSave}>{t('agentModels.saveChannel')}</Button>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>{t('agentModels.cancel')}</Button>
      </div>
    </form>
  );
}

/** Used by Settings to save and switch model channels for the Agent CLIs on the current server. */
export default function AgentModelsSettingsTab() {
  const { t } = useTranslation('settings');
  // The available Agents and channels belong to the server reached by this window.
  const [host, setHost] = useState<HostModelStatus>();
  // Retain reusable channels and official presets returned by this host.
  const [library, setLibrary] = useState<ModelLibrary>();
  // Only checked Agents receive a configuration change or test request.
  const [selected, setSelected] = useState<ConfigurableModelAgent[]>([]);
  // Preserve the user's selected channel independently of the installed defaults.
  const [channelId, setChannelId] = useState('deepseek-flash');
  // Hold an unsaved channel form, including any replacement credential, until saved or closed.
  const [draft, setDraft] = useState<AgentModelChannelDraft>();
  // A transient key allows testing or using a preset before saving it.
  const [apiKey, setApiKey] = useState('');
  // Guard against duplicate or conflicting requests.
  const [pending, setPending] = useState<ModelAction | 'save' | 'delete'>();
  // Multiple Agents in an operation can succeed or fail independently.
  const [feedback, setFeedback] = useState<{ action: ModelAction; results: ActionResult[] }>();
  // Request-level failures can occur before the server returns individual results.
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void Promise.all([
      api.settings.agentModels().then(readApiJson<HostModelStatus>),
      api.settings.agentModelChannels().then(readApiJson<ModelLibrary>),
    ]).then(([status, models]) => {
      if (!active) return;
      setHost(status);
      setLibrary(models);
      setSelected(status.agents.filter((agent) => agent.installed && !agent.issue).map(({ agent }) => agent));
      const defaultModel = status.agents.find(({ model }) => model)?.model;
      const current = [...models.channels, ...models.presets].find(({ model }) => model === defaultModel);
      if (current) setChannelId(current.id);
    }).catch((reason: Error) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, []);

  const channel = [...library?.channels ?? [], ...library?.presets ?? []].find(({ id }) => id === channelId);
  const savedChannel = library?.channels.some(({ id }) => id === channelId);
  const selectedAgents = selected.filter((agent) =>
    compatible(channel, agent) && host?.agents.some((entry) => entry.agent === agent && entry.installed && !entry.issue));
  const canSubmit = !draft && !pending && !!channel && selectedAgents.length > 0 && (!!apiKey.trim() || channel.hasKey);

  function selectChannel(id: string) {
    setChannelId(id);
    setApiKey('');
    setDraft(undefined);
    setFeedback(undefined);
    setError('');
  }

  async function act(action: ModelAction, agent?: ConfigurableModelAgent) {
    setPending(action);
    setError('');
    setFeedback(undefined);
    try {
      const input = { agents: selectedAgents, channelId, apiKey: apiKey.trim() || undefined };
      if (action === 'test') {
        const result = await readApiJson<{ results: ActionResult[] }>(await api.settings.testAgentModels(input));
        setFeedback({ action, results: result.results });
      } else {
        const response = action === 'restore' && agent
          ? await api.settings.restoreAgentModel(agent) : await api.settings.applyAgentModels(input);
        const result = await readApiJson<HostModelStatus & { results: ActionResult[] }>(response);
        setHost(result);
        setFeedback({ action, results: result.results });
        if (action === 'apply' && channel?.hasKey && result.results.every(({ ok }) => ok)) setApiKey('');
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('agentModels.requestFailed'));
    } finally {
      setPending(undefined);
    }
  }

  async function save() {
    if (!draft) return;
    setPending('save');
    setError('');
    try {
      const { name, model, chatUrl, messagesUrl, apiKey: replacement, ...identity } = draft;
      const response = await api.settings.saveAgentModelChannel({
        ...identity, name: name.trim(), model: model.trim(),
        chatUrl: chatUrl?.trim() || undefined, messagesUrl: messagesUrl?.trim() || undefined,
        apiKey: replacement?.trim() || undefined,
      });
      const result = await readApiJson<ModelLibrary & { channelId: string }>(response);
      setLibrary(result);
      selectChannel(result.channelId);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('agentModels.requestFailed'));
    } finally {
      setPending(undefined);
    }
  }

  async function remove() {
    if (!channel || !window.confirm(t('agentModels.confirmDelete', { channel: channel.name }))) return;
    setPending('delete');
    setError('');
    try {
      const result = await readApiJson<ModelLibrary>(await api.settings.deleteAgentModelChannel(channel.id));
      setLibrary(result);
      selectChannel(result.channels[0]?.id ?? result.presets[0]?.id ?? '');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('agentModels.requestFailed'));
    } finally {
      setPending(undefined);
    }
  }

  function openEditor(option?: AgentModelChannel) {
    setError('');
    setFeedback(undefined);
    setDraft(option ? {
      id: savedChannel ? option.id : undefined,
      presetId: savedChannel ? option.presetId : option.id,
      name: option.name, model: option.model, chatUrl: option.chatUrl, messagesUrl: option.messagesUrl,
      apiKey: apiKey || undefined,
    } : EMPTY_CHANNEL);
  }

  return (
    <div className="mx-auto w-full max-w-2xl space-y-5">
      <header className="space-y-1.5">
        <h3 className="text-lg font-semibold text-foreground">{t('mainTabs.agentModels')}</h3>
        {host && <p className="flex items-center gap-2 break-all text-sm text-muted-foreground">
          <Server aria-hidden="true" className="h-4 w-4 shrink-0" />
          {t('agentModels.host', { hostname: host.hostname })}
        </p>}
      </header>

      {!error && (!host || !library) && <p role="status" className="text-sm text-muted-foreground">{t('agentModels.loading')}</p>}

      {host && library && <>
        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-48 flex-1 space-y-1 text-sm font-medium">
              <span>{t('agentModels.channel')}</span>
              <select aria-label={t('agentModels.channel')} value={channelId} disabled={Boolean(pending)} onChange={(event) => selectChannel(event.target.value)}
                className="block h-9 w-full rounded-md border border-input bg-background px-2.5 text-sm">
                {!!library.channels.length && <optgroup label={t('agentModels.savedChannels')}>
                  {library.channels.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </optgroup>}
                <optgroup label={t('agentModels.presets')}>
                  {library.presets.map(({ id, name, provider }) => <option key={id} value={id}>{provider} · {name}</option>)}
                </optgroup>
              </select>
            </label>
            <Button type="button" variant="outline" disabled={Boolean(pending)} onClick={() => openEditor()}>
              <Plus aria-hidden="true" className="mr-1 h-4 w-4" />{t('agentModels.addChannel')}
            </Button>
          </div>
          {channel && !draft && <>
            <p className="break-all text-xs text-muted-foreground">{channel.model}</p>
            {!savedChannel && <label className="block space-y-1 text-sm">
              <span>{t('agentModels.key')}</span>
              <Input type="password" autoComplete="off" spellCheck={false} maxLength={512} value={apiKey} disabled={Boolean(pending)}
                onChange={(event) => { setApiKey(event.target.value); setFeedback(undefined); }}
                placeholder={t(channel.hasKey ? 'agentModels.reuseKey' : 'agentModels.enterKey')} />
            </label>}
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={Boolean(pending)} onClick={() => openEditor(channel)}>
                {t(savedChannel ? 'agentModels.editChannel' : 'agentModels.savePreset')}
              </Button>
              {savedChannel && <Button type="button" variant="ghost" size="sm" disabled={Boolean(pending)} onClick={() => void remove()}>
                {t('agentModels.deleteChannel')}
              </Button>}
            </div>
          </>}
        </div>

        {draft && <ModelChannelForm draft={draft} busy={!!pending} onChange={setDraft}
          onSave={() => void save()} onCancel={() => setDraft(undefined)} />}

        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-1 text-sm font-medium">{t('agentModels.agents')}</legend>
          {host.agents.map(({ agent, installed, model, canRestore, issue }) => {
            const supportsChannel = compatible(channel, agent);
            return <div key={agent} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-border p-3">
              <label className="flex min-w-0 flex-1 items-center gap-3">
                <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary"
                  checked={selectedAgents.includes(agent)} disabled={Boolean(pending || !installed || issue || !supportsChannel)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((current) => checked ? [...current, agent] : current.filter((id) => id !== agent));
                    setFeedback(undefined);
                  }} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{AGENT_NAME[agent]}</span>
                  <span className="block break-words text-xs text-muted-foreground">
                    {issue ? t('agentModels.result.' + issue)
                      : !installed ? t('agentModels.result.not_installed')
                        : !supportsChannel ? t('agentModels.result.protocol_unavailable')
                          : model || t('agentModels.unconfigured')}
                  </span>
                </span>
              </label>
              {canRestore && <Button variant="outline" size="sm" type="button" disabled={Boolean(pending)}
                aria-label={t('agentModels.restoreAgent', { agent: AGENT_NAME[agent] })}
                onClick={() => void act('restore', agent)}
              >{t('agentModels.restore')}</Button>}
            </div>;
          })}
        </fieldset>

        <p className="text-xs leading-relaxed text-muted-foreground">{t('agentModels.effect')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={!canSubmit} onClick={() => void act('test')}>
            {t(pending === 'test' ? 'agentModels.testing' : 'agentModels.test')}
          </Button>
          <Button type="button" disabled={!canSubmit} onClick={() => void act('apply')}>
            {t(pending === 'apply' ? 'agentModels.applying' : 'agentModels.apply')}
          </Button>
        </div>
      </>}

      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {feedback && <ul role="status" className="space-y-1.5 rounded-lg border border-border p-3 text-sm">
        {feedback.results.map(({ agent, ok, error: issue, httpStatus }) => (
          <li key={agent} className={ok ? 'text-foreground' : 'text-destructive'}>
            <span className="font-medium">{AGENT_NAME[agent]}</span>
            {' · '}
            {t('agentModels.result.' + (ok ? feedback.action : issue ?? 'write_failed'), { status: httpStatus })}
          </li>
        ))}
      </ul>}
    </div>
  );
}
