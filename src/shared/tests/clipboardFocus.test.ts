import { afterEach, expect, test, vi } from 'vitest';

import { copyTextToClipboard } from '@/shared/utils';

const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
afterEach(() => {
  vi.unstubAllGlobals();
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else Reflect.deleteProperty(document, 'execCommand');
  document.body.replaceChildren();
  document.getSelection()?.removeAllRanges();
});

test.each([true, false])('fallback copy returning %s preserves editor focus and selection', async (success) => {
  vi.stubGlobal('navigator', { clipboard: undefined });
  const command = vi.fn(() => success);
  Object.defineProperty(document, 'execCommand', { value: command, configurable: true });
  const editor = document.createElement('textarea');
  editor.value = 'unfinished draft';
  document.body.append(editor);
  editor.focus();
  editor.setSelectionRange(2, 6, 'backward');
  expect(await copyTextToClipboard('copied message')).toBe(success);
  expect(command).toHaveBeenCalledExactlyOnceWith('copy');
  expect(document.activeElement).toBe(editor);
  expect([editor.selectionStart, editor.selectionEnd, editor.selectionDirection]).toEqual([2, 6, 'backward']);
  expect(document.querySelectorAll('textarea')).toHaveLength(1);
});

test('fallback failure restores selected message text and leaves no temporary editor', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) } });
  Object.defineProperty(document, 'execCommand', { value: () => { throw new Error('Unsupported'); }, configurable: true });
  const message = document.createElement('p');
  message.textContent = 'selected response';
  const button = document.createElement('button');
  document.body.append(message, button);
  button.focus();
  const range = document.createRange();
  range.selectNodeContents(message);
  document.getSelection()?.removeAllRanges();
  document.getSelection()?.addRange(range);
  expect(document.getSelection()?.toString()).toBe('selected response');
  expect(await copyTextToClipboard('response')).toBe(false);
  expect(document.activeElement).toBe(button);
  expect(document.getSelection()?.toString()).toBe('selected response');
  expect(document.querySelector('textarea')).toBeNull();
});
