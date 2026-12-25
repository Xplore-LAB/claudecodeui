import { useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';

import TranscriptQuoteButton from '@/modules/chat/transcript/TranscriptQuoteButton';

function QuoteDraft({ maxLength }: { maxLength?: number }) {
  const transcript = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // The test models the existing editable draft and uses a separate view for text outside the transcript.
  const [draft, setDraft] = useState('检查这段日志');
  return (
    <div>
      <div ref={transcript}>
        <pre data-quotable-message>{'第一行\n第二行'}</pre>
        <p data-quotable-message>另一条消息</p>
        <span>消息旁边的工具状态</span>
      </div>
      <p>对话区域外的文字</p>
      <label>Composer<textarea ref={textarea} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>
      <TranscriptQuoteButton transcriptRef={transcript} textareaRef={textarea} setInput={setDraft} maxLength={maxLength} />
    </div>
  );
}

function select(start: HTMLElement, end = start) {
  const range = document.createRange();
  range.setStart(start.firstChild!, 0);
  range.setEnd(end.firstChild!, end.firstChild!.textContent!.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  fireEvent(document, new Event('selectionchange'));
}

test('quotes only the native selection and appends it to the existing draft', () => {
  render(<QuoteDraft />);
  select(screen.getByText(/第一行/));
  fireEvent.click(screen.getByRole('button', { name: 'Quote selection' }));
  const draft = screen.getByRole('textbox', { name: 'Composer' }) as HTMLTextAreaElement;
  expect(draft.value).toBe('检查这段日志\n\n> 第一行\n> 第二行\n\n');
  expect(document.activeElement).toBe(draft);
  expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull();
});

test('ignores selections across messages and outside message bodies', () => {
  render(<QuoteDraft />);
  select(screen.getByText(/第一行/), screen.getByText('另一条消息'));
  expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull();
  select(screen.getByText('对话区域外的文字'));
  expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull();
  select(screen.getByText('消息旁边的工具状态'));
  expect(screen.queryByRole('button', { name: 'Quote selection' })).toBeNull();
});

test('truncates only the new quote when the native composer is near its limit', () => {
  render(<QuoteDraft maxLength={15} />);
  select(screen.getByText(/第一行/));
  fireEvent.click(screen.getByRole('button', { name: 'Quote selection' }));
  const draft = screen.getByRole('textbox', { name: 'Composer' }) as HTMLTextAreaElement;
  expect(draft.value).toBe('检查这段日志\n\n> 第一…\n\n');
  expect(draft.value.length).toBe(15);
});
