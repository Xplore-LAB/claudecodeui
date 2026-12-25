import assert from 'node:assert/strict';

import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { test, vi } from 'vitest';

import QuestionNavigation from '@/modules/chat/transcript/QuestionNavigation';
import type { ChatMessage } from '@/shared/types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

test('compact navigation includes indexed questions beyond the one loaded prompt', async () => {
  const older = { summary: 'old question', timestamp: '2024-01-01T00:00:00Z' };
  const recent: ChatMessage = { type: 'user', content: 'recent question', timestamp: '2024-01-02T00:00:00Z' };
  const onReveal = vi.fn(async () => true);
  const scrollContainerRef = { current: null };
  const { container, getByRole, getByText } = render(
    <QuestionNavigation messages={[recent]} scrollContainerRef={scrollContainerRef} hasOlderMessages={false}
      indexedQuestions={[older]} indexStatus="ready" onReveal={onReveal} />,
  );

  const trigger = getByRole('button', { name: 'questionNavigation.title' });
  assert.equal(trigger.textContent, '2');
  const markers = container.querySelector<HTMLOListElement>('.chat-question-markers');
  assert.ok(markers);
  fireEvent.click(within(markers).getByRole('button', { name: 'old question' }));
  await waitFor(() => assert.equal(within(markers).getByRole('button', { name: 'old question' }).getAttribute('aria-current'), 'location'));

  fireEvent.click(trigger);
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');
  fireEvent.click(getByText('old question'));
  assert.deepEqual(onReveal.mock.calls, [[older.timestamp], [older.timestamp]]);
  await waitFor(() => assert.equal(trigger.getAttribute('aria-expanded'), 'false'));
});

test('the question outline updates its current entry when the transcript is scrolled', async () => {
  const first: ChatMessage = { type: 'user', content: 'first question', timestamp: '2024-01-01T00:00:00Z' };
  const last: ChatMessage = { type: 'user', content: 'last question', timestamp: '2024-01-02T00:00:00Z' };
  const transcript = document.createElement('div');
  Object.defineProperties(transcript, {
    clientHeight: { value: 400 },
    scrollHeight: { value: 1200 },
  });
  for (const [message, offset] of [[first, 0], [last, 650]] as const) {
    const row = document.createElement('div');
    row.dataset.userPrompt = '';
    row.dataset.messageTimestamp = String(message.timestamp);
    row.getBoundingClientRect = () => new DOMRect(0, offset - transcript.scrollTop, 300, 50);
    transcript.append(row);
  }
  transcript.scrollTop = 800;

  const { container } = render(
    <QuestionNavigation messages={[first, last]} scrollContainerRef={{ current: transcript }} hasOlderMessages={false} onReveal={vi.fn(async () => true)} />,
  );
  const panel = container.querySelector<HTMLElement>('.chat-question-panel');
  assert.ok(panel);
  const current = (name: string) => within(panel).getByRole('button', { name }).getAttribute('aria-current');
  assert.equal(current('last question'), 'location');
  transcript.scrollTop = 0;
  fireEvent.scroll(transcript);
  await waitFor(() => assert.equal(current('first question'), 'location'));
  assert.equal(current('last question'), null);
});
