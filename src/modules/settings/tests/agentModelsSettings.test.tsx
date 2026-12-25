import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import AgentModelsSettingsTab from '@/modules/settings/tabs/AgentModelsSettingsTab';

const mocks = vi.hoisted(() => ({
  status: vi.fn(), channels: vi.fn(), save: vi.fn(), remove: vi.fn(),
  testModels: vi.fn(), apply: vi.fn(), restore: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: { hostname?: string }) => values?.hostname ?? key }),
}));
vi.mock('@/shared/api', async (original) => ({
  ...await original<Record<string, unknown>>(),
  api: {
    settings: {
      agentModels: mocks.status, agentModelChannels: mocks.channels,
      saveAgentModelChannel: mocks.save, deleteAgentModelChannel: mocks.remove,
      testAgentModels: mocks.testModels, applyAgentModels: mocks.apply, restoreAgentModel: mocks.restore,
    },
  },
}));

const host = {
  hostname: 'test-server',
  agents: ['claude', 'openclaw', 'dsh'].map((agent) =>
    ({ agent, installed: true, model: null, canRestore: false, issue: null })),
};
const presets = [
  { id: 'deepseek-flash', model: 'deepseek-flash', name: 'Flash', provider: 'DeepSeek',
    messagesUrl: 'https://test.example/anthropic', chatUrl: 'https://test.example', hasKey: true },
  { id: 'openai-gpt', model: 'gpt', name: 'GPT', provider: 'OpenAI',
    chatUrl: 'https://openai.example/v1', hasKey: false },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.status.mockResolvedValue(Response.json(host));
  mocks.channels.mockResolvedValue(Response.json({ presets, channels: [] }));
});

test('chooses an official preset, omits incompatible Agents, and applies the checked targets', async () => {
  mocks.testModels.mockResolvedValue(Response.json({ results: [{ agent: 'openclaw', ok: true }] }));
  mocks.apply.mockResolvedValue(Response.json({
    ...host, agents: host.agents.map((agent) => ({ ...agent, canRestore: agent.agent === 'openclaw' })),
    results: [{ agent: 'openclaw', ok: true }],
  }));

  render(<AgentModelsSettingsTab />);
  await screen.findByText('test-server');
  fireEvent.change(screen.getByLabelText('agentModels.channel'), { target: { value: 'openai-gpt' } });
  expect((screen.getByRole('checkbox', { name: /Claude Code/ }) as HTMLInputElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: /DSH/ }));
  fireEvent.change(screen.getByLabelText('agentModels.key'), { target: { value: 'fixture-key' } });

  const input = { agents: ['openclaw'], channelId: 'openai-gpt', apiKey: 'fixture-key' };
  fireEvent.click(screen.getByRole('button', { name: 'agentModels.test' }));
  await screen.findByText('agentModels.result.test', { exact: false });
  expect(mocks.apply).not.toHaveBeenCalled();
  expect(mocks.testModels).toHaveBeenCalledWith(input);

  await waitFor(() => expect((screen.getByRole('button', { name: 'agentModels.apply' }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button', { name: 'agentModels.apply' }));
  await screen.findByText('agentModels.result.apply', { exact: false });
  expect(mocks.apply).toHaveBeenCalledWith(input);
  expect(screen.getByRole('button', { name: 'agentModels.restoreAgent' })).toBeTruthy();
});

test('saves URL, model and key in a custom channel and selects the saved channel', async () => {
  mocks.save.mockResolvedValue(Response.json({
    presets, channelId: 'saved-channel',
    channels: [{ id: 'saved-channel', model: 'local/model', name: 'My model', chatUrl: 'http://127.0.0.1:9000/v1', hasKey: true }],
  }));
  render(<AgentModelsSettingsTab />);
  await screen.findByText('test-server');

  fireEvent.click(screen.getByRole('button', { name: 'agentModels.addChannel' }));
  fireEvent.change(screen.getByLabelText('agentModels.channelName'), { target: { value: 'My model' } });
  fireEvent.change(screen.getByLabelText('agentModels.modelId'), { target: { value: 'local/model' } });
  fireEvent.change(screen.getByLabelText('agentModels.chatUrl'), { target: { value: 'http://127.0.0.1:9000/v1' } });
  fireEvent.change(screen.getByLabelText('agentModels.key'), { target: { value: 'local-fixture-key' } });
  fireEvent.click(screen.getByRole('button', { name: 'agentModels.saveChannel' }));

  await screen.findByRole('option', { name: 'My model' });
  expect(mocks.save).toHaveBeenCalledWith({
    name: 'My model', model: 'local/model', chatUrl: 'http://127.0.0.1:9000/v1',
    messagesUrl: undefined, apiKey: 'local-fixture-key',
  });
  expect((screen.getByLabelText('agentModels.channel') as HTMLSelectElement).value).toBe('saved-channel');
  expect(screen.queryByDisplayValue('local-fixture-key')).toBeNull();
  expect((screen.getByRole('button', { name: 'agentModels.apply' }) as HTMLButtonElement).disabled).toBe(false);
});
