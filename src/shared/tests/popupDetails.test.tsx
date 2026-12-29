import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { PopupDetails } from '@/shared/ui';

test('a floating disclosure dismisses on outside press and consumes only the first Escape', () => {
  render(<PopupDetails className=""><summary>Tools</summary><button>Inspect</button></PopupDetails>);
  const trigger = screen.getByText('Tools');
  const popup = trigger.closest('details')!;
  fireEvent.click(trigger);
  fireEvent.pointerDown(screen.getByText('Inspect'));
  expect(popup.open).toBe(true);
  fireEvent.pointerDown(document.body);
  expect(popup.open).toBe(false);
  fireEvent.click(trigger);
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
  expect(popup.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true);
});

test('selecting the current tab also closes a floating tab bar, without swallowing the selection', () => {
  const select = vi.fn();
  render(<PopupDetails className="" closeOnSelect>
    <summary>Views</summary>
    <button role="tab" aria-selected onClick={select}><span>Chat</span></button>
  </PopupDetails>);
  const trigger = screen.getByText('Views');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByText('Chat'));
  expect(select).toHaveBeenCalledOnce();
  expect(trigger.closest('details')!.open).toBe(false);
});
