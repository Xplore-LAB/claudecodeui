import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { DshGoPluginPanels } from '@/modules/plugins/DshGoPluginPanels';

const requests = vi.hoisted(() => vi.fn());
const runCommand = vi.hoisted(() => vi.fn(async (_name: string) => true));
vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ insertComposerText: () => true, runReadOnlyChatCommand: runCommand }),
}));
vi.mock('@/shared/api', () => ({ authenticatedFetch: requests }));
vi.mock('@/modules/chat', () => ({
  NativeDshReply: ({ pluginPreview, onPluginAction }: {
    pluginPreview: { view: string };
    onPluginAction?: (action: string, value: unknown, gesture: boolean) => Promise<boolean>;
  }) => <>
    <p>{pluginPreview.view}</p>
    <button onClick={() => void onPluginAction?.('open', {}, false)}>Field change</button>
    <button onClick={() => void onPluginAction?.('open', {}, true)}>Open linked panel</button>
  </>,
}));

test('only an explicit gesture opens a known panel in the same DSH Go plugin', async () => {
  const json = (body: unknown) => new Response(JSON.stringify(body));
  requests.mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('/contributions')) {
      return json({ plugins: [
        { pkg: 'example-plugin', contributes: { panels: [
          { id: 'entry', title: 'Entry point', ready: true },
          { id: 'destination', title: 'Destination panel', ready: true },
        ] } },
        { pkg: 'other-plugin', contributes: { panels: [{ id: 'destination', title: 'Other panel', ready: true }] } },
      ] });
    }
    if (url.pathname.endsWith('/action')) return json({ accepted: true, openPanelId: 'destination', toastText: 'Action returned' });
    return json({ view: url.searchParams.get('id'), allowedActions: ['open'] });
  });

  render(<DshGoPluginPanels />);
  fireEvent.click(screen.getByRole('button', { name: 'DSH Go 插件面板' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Entry point' }));
  await screen.findByText('entry');
  fireEvent.click(screen.getByRole('button', { name: 'Field change' }));
  await screen.findByText('Action returned');
  expect(screen.queryByText('destination', { exact: true })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open linked panel' }));
  await screen.findByText('destination', { exact: true });
  await waitFor(() => expect(requests.mock.calls.some(([path]) => path.includes('pkg=example-plugin&id=destination'))).toBe(true));
  expect(requests.mock.calls.some(([path]) => path.includes('pkg=other-plugin'))).toBe(false);
});

test('the plugin command reaches the chat command handler only after confirmation', async () => {
  const json = (body: unknown) => new Response(JSON.stringify(body));
  const onRunCommand = vi.fn();
  runCommand.mockClear();
  requests.mockImplementation(async (path: string) => {
    if (path.includes('/contributions')) {
      return json({ plugins: [{ pkg: 'example', contributes: { panels: [{ id: 'entry', title: 'Entry', ready: true }] } }] });
    }
    if (path.endsWith('/action')) return json({ accepted: true, commandName: 'status' });
    return json({ view: 'example', allowedActions: ['open'] });
  });
  render(<DshGoPluginPanels onRunCommand={onRunCommand} />);
  fireEvent.click(screen.getByRole('button', { name: 'DSH Go 插件面板' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Entry' }));
  await screen.findByText('example');
  fireEvent.click(screen.getByRole('button', { name: 'Open linked panel' }));
  const confirm = await screen.findByRole('button', { name: '确认运行命令' });
  expect(runCommand).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(runCommand).toHaveBeenCalledExactlyOnceWith('status'));
  expect(onRunCommand).toHaveBeenCalledOnce();
});

test('a directly opened panel can follow its plugin link and return without the panel list', async () => {
  const paths: URL[] = [];
  requests.mockImplementation(async (path: string) => {
    const url = new URL(path, 'http://localhost');
    paths.push(url);
    if (url.pathname.endsWith('/action')) {
      return new Response(JSON.stringify({ accepted: true, openPanelId: 'destination' }));
    }
    return new Response(JSON.stringify({ view: url.searchParams.get('id'), allowedActions: ['open'] }));
  });
  render(<DshGoPluginPanels autoLoad sessionId="chat-1"
    initialPanel={{ pkg: 'example-plugin', id: 'entry', title: 'Entry point' }} />);
  await screen.findByText('entry', { exact: true });
  fireEvent.click(screen.getByRole('button', { name: 'Open linked panel' }));
  await screen.findByText('destination', { exact: true });
  fireEvent.click(screen.getByRole('button', { name: '返回上一个面板' }));
  await screen.findByText('entry', { exact: true });
  expect(paths.filter(url => url.pathname.endsWith('/panel')).map(url => [
    url.searchParams.get('pkg'), url.searchParams.get('id'), url.searchParams.get('sessionId'),
  ])).toEqual([
    ['example-plugin', 'entry', 'chat-1'],
    ['example-plugin', 'destination', 'chat-1'],
    ['example-plugin', 'entry', 'chat-1'],
  ]);
  expect(paths.some(url => url.pathname.endsWith('/contributions'))).toBe(false);
});
