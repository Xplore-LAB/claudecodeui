import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { test } from 'vitest';
import '@/modules/i18n';

import { normalizedToChatMessages } from '@/modules/chat/hooks/useChatMessages';
import MessageComponent from '@/modules/chat/transcript/MessageComponent';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import type { ChatMessage, DiffLine, NormalizedMessage } from '@/shared/types';

/**
 * MessageComponent used to render <StreamingMarkdown> while a reply was
 * streaming and <Markdown> once it finished. React treats a different element
 * type in the same position as a different component, so every reply threw away
 * its DOM and rebuilt it at the moment it completed — losing a text selection
 * the user had already started making inside it, and any in-block state such as
 * a code block's "Copied" tick.
 *
 * This asserts on the node identity because that is what the browser keys a
 * selection to; asserting on the HTML would pass either way.
 */

const CONTENT = 'First paragraph.\n\nSecond paragraph.\n';

const assistantMessage = (isStreaming: boolean): ChatMessage => ({
  type: 'assistant',
  content: CONTENT,
  timestamp: '2026-08-21T10:00:00.000Z',
  isStreaming,
});

const createDiff = (): DiffLine[] => [];

// MessageSpeakControl reads the voice preference, so the real provider is
// needed rather than a stub.
const renderMessage = (isStreaming: boolean) => (
  <UiPreferencesProvider>
    <MessageComponent
      message={assistantMessage(isStreaming)}
      prevMessage={null}
      createDiff={createDiff}
      provider="claude"
    />
  </UiPreferencesProvider>
);

test('a reply keeps its DOM when it stops streaming', async () => {
  const { container, rerender, findByText } = render(renderMessage(true));
  await findByText('First paragraph.');

  const blocksWhileStreaming = [...container.querySelectorAll('[class*="mb-2"]')];
  assert.ok(blocksWhileStreaming.length > 0, 'expected the reply to have rendered blocks');

  rerender(renderMessage(false));

  const blocksAfter = [...container.querySelectorAll('[class*="mb-2"]')];
  assert.deepEqual(
    blocksAfter.map((node) => blocksWhileStreaming.indexOf(node) !== -1),
    blocksAfter.map(() => true),
    'the finished reply must reuse the nodes it was streaming into',
  );
});

test('the finished reply still shows its whole content', async () => {
  const { container, rerender, findByText } = render(renderMessage(true));
  await findByText('First paragraph.');
  rerender(renderMessage(false));

  assert.match(container.textContent ?? '', /First paragraph\./);
  assert.match(container.textContent ?? '', /Second paragraph\./);
});

test('AGY thinking opens as it streams, updates the same card and can be collapsed', async () => {
  const row: NormalizedMessage = {
    id: 'thought', sessionId: 'agy', kind: 'thinking', provider: 'acp',
    timestamp: '2026-12-16T00:00:00.000Z', status: 'in_progress', content: 'Reviewing inputs',
  };
  const renderThought = (record: NormalizedMessage) => (
    <UiPreferencesProvider>
      <MessageComponent message={normalizedToChatMessages([record])[0]} provider="acp" agentId="agy"
        showThinking prevMessage={null} createDiff={createDiff} />
    </UiPreferencesProvider>
  );
  const view = render(renderThought(row));
  await view.findByText('Reviewing inputs');
  assert.match(view.getByRole('img', { name: 'Antigravity' }).getAttribute('src') ?? '', /icons\/antigravity\.png$/);
  const toggle = view.getByRole('button', { name: /Thinking/ });
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');

  view.rerender(renderThought({ ...row, content: 'Reviewing inputs and drafting' }));
  assert.equal(view.getByRole('button', { name: /Thinking/ }), toggle);
  assert.ok(view.getByText('Reviewing inputs and drafting'));
  fireEvent.click(toggle);
  view.rerender(renderThought({ ...row, content: 'Drafted an outline' }));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  fireEvent.click(toggle);
  view.rerender(renderThought({ ...row, status: 'completed' }));
  await waitFor(() => assert.equal(toggle.getAttribute('aria-expanded'), 'false'), { timeout: 2000 });
  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
});

test('AGY plan updates its checklist in place using the reported step states', () => {
  const row: NormalizedMessage = {
    id: 'agy-plan', sessionId: 'agy', kind: 'tool_use', provider: 'acp',
    timestamp: '2026-12-16T00:00:00.000Z', toolName: 'TodoWrite', toolId: 'agy-plan',
  };
  const renderPlan = (firstStatus: string, secondStatus: string) => (
    <UiPreferencesProvider>
      <MessageComponent message={normalizedToChatMessages([{
        ...row, toolInput: { todos: [
          { content: 'Read the input', status: firstStatus },
          { content: 'Summarize the findings', status: secondStatus },
        ] },
      }])[0]} provider="acp" agentId="agy" prevMessage={null} createDiff={createDiff} />
    </UiPreferencesProvider>
  );

  const view = render(renderPlan('in_progress', 'pending'));
  const checkboxRows = view.getAllByRole('listitem');
  assert.deepEqual(checkboxRows.map(element => element.dataset.status), ['in_progress', 'pending']);

  view.rerender(renderPlan('completed', 'in_progress'));
  assert.deepEqual(view.getAllByRole('listitem'), checkboxRows);
  assert.deepEqual(checkboxRows.map(element => element.dataset.status), ['completed', 'in_progress']);
});

test('an ACP operation with an empty success result omits the empty output card', () => {
  const row: NormalizedMessage = {
    id: 'agy-tool', sessionId: 'agy', kind: 'tool_use', provider: 'acp',
    timestamp: '2026-12-16T00:00:00.000Z', toolName: 'Inspect workspace', toolId: 'agy-tool',
    status: 'completed', toolInput: {}, toolResult: { content: '', isError: false },
  };
  const view = render(
    <UiPreferencesProvider>
      <MessageComponent message={normalizedToChatMessages([row])[0]} provider="acp" agentId="agy"
        prevMessage={null} createDiff={createDiff} />
    </UiPreferencesProvider>,
  );
  assert.ok(view.getByText('Inspect workspace'));
  assert.equal(view.queryByText('Output'), null);
});
