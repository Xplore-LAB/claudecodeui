import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render as renderComponent, screen, within } from '@testing-library/react';

import { SubagentPanel } from '@/modules/chat/tools/SubagentPanel';
import { createCachedDiffCalculator } from '@/modules/chat/utils/messageTransforms';
import type { LiveTaskStatus, SubagentInfo, ToolResult } from '@/shared/types';

const createDiff = createCachedDiffCalculator();

const render = (toolResult: ToolResult | null, subagent?: SubagentInfo, taskStatus?: LiveTaskStatus) =>
  renderToStaticMarkup(
    React.createElement(SubagentPanel, {
      toolInput: JSON.stringify({ subagent_type: 'Explore', description: 'Survey the repo' }, null, 2),
      toolResult,
      subagent,
      taskStatus,
      createDiff,
    }),
  );

/**
 * A live run never goes through the history reader, so the card has no
 * `subagent` metadata to read a status off — it falls back to the tool result.
 * For a background agent that result is only the launch acknowledgement, which
 * lands about a second after the Agent call, so the fallback used to flip the
 * card to "done" while the agent was still working.
 */
describe('a background agent card at the moment it launches', () => {
  it('stays running when only the async launch acknowledgement has arrived', () => {
    const markup = render({
      content: 'Async agent launched successfully. agentId: internal bookkeeping',
      isError: false,
      toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
    });

    expect(markup).toContain('running');
    expect(markup).not.toContain('done');
  });

  it('settles a synchronous agent as soon as its result arrives', () => {
    const markup = render({
      content: 'The repo has two packages.',
      isError: false,
      toolUseResult: { agentId: 'a1' },
    });

    expect(markup).toContain('done');
    expect(markup).not.toContain('running');
  });

  it('defers to the status the server reports once it has one', () => {
    const markup = render(
      {
        content: 'The repo has two packages.',
        isError: false,
        toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
      },
      { id: 'a1', status: 'completed' },
    );

    expect(markup).toContain('done');
    expect(markup).not.toContain('running');
  });

  it('shows a background agent whose run ended before it reported as having no result', () => {
    // Neither outcome is true here: the agent did not finish, and it is not
    // still working either — the process it ran in is gone. A spinner would
    // promise a result that is never coming; a check mark would claim one
    // that never arrived.
    const markup = render(
      {
        content: '',
        isError: false,
        toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
      },
      { id: 'a1', status: 'stopped' },
    );

    expect(markup).toContain('no result');
    expect(markup).toContain('title="The run ended before this agent reported back"');
    expect(markup).not.toContain('running');
    expect(markup).not.toContain('done');
    expect(markup).not.toContain('lucide-circle-check');
  });

  it('settles from the live stream\'s task events before history reloads', () => {
    // Mid-run there is no `subagent` yet — that comes from the history reader
    // — but the SDK reports on the task as it goes, and its notification is
    // the outcome the card was waiting for.
    const launch: ToolResult = {
      content: 'Async agent launched successfully. agentId: internal bookkeeping',
      isError: false,
      toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'a1' },
    };

    expect(render(launch, undefined, { status: 'running', usage: { totalTokens: 1, toolUses: 3, durationMs: 1 } })).toContain('running');
    expect(render(launch, undefined, { status: 'completed', summary: 'Agent "Survey the repo" finished' })).toContain('done');
    expect(render(launch, undefined, { status: 'failed' })).toContain('failed');
    expect(render(launch, undefined, { status: 'stopped' })).toContain('no result');
  });
});

it('previews recent activity and expands to timestamps and child tool output', () => {
  renderComponent(
    <SubagentPanel
      toolInput={{ description: 'Verify Total' }}
      subagent={{ id: 'agent-1', status: 'completed', name: 'verify_total', activityCount: 3 }}
      activity={[
        { kind: 'update', timestamp: '2026-07-07T00:00:03.000Z' },
        { kind: 'tool', toolName: 'exec', toolInput: 'text(1901);', toolResult: { content: '1901', isError: false } },
        { kind: 'text', content: 'Verification received.', timestamp: '2026-07-07T00:00:05.000Z' },
      ]}
      toolResult={{ content: 'The verified sum is 1901.', isError: false }}
      createDiff={createDiff}
    />,
  );

  const agent = screen.getByRole('button', { name: /Verify Total.*Verification received/ });
  expect(agent.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Progress update received')).toBeNull();
  expect(screen.queryByText('verify_total')).toBeNull();

  fireEvent.click(agent);
  expect(agent.getAttribute('aria-expanded')).toBe('true');
  const timeline = screen.getByRole('list');
  expect(within(timeline).getByText('Progress update received')).toBeTruthy();
  expect(timeline.querySelector('time')?.dateTime).toBe('2026-07-07T00:00:03.000Z');
  fireEvent.click(within(timeline).getByRole('button', { name: /output/i }));
  expect(within(timeline).getByText('1901')).toBeTruthy();
  expect(screen.getByText('The verified sum is 1901.')).toBeTruthy();
});
