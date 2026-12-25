import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';

import { DraftRefinementButton } from '@/modules/chat/composer/DraftRefinementButton';

const refineDraft = vi.hoisted(() => vi.fn());
vi.mock('@/shared/api', () => ({ api: { user: { refineDraft } } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'zh-CN' }, t: () => '关闭' }) }));

function DraftHarness() {
  const [draft, setDraft] = useState('嗯先看一下结果，别改数据');
  return <>
    <textarea aria-label="草稿" value={draft} onChange={event => setDraft(event.target.value)} />
    <DraftRefinementButton draft={draft} disabled={false} replaceDraft={(expected, edited) => {
      if (draft !== expected) return false;
      setDraft(edited);
      return true;
    }} />
  </>;
}

test('refinement edits only the draft and can restore the exact original', async () => {
  refineDraft.mockReset().mockResolvedValue(Response.json({ text: '先查看结果，保留原始数据。', questions: ['需要查看哪一份结果？'] }));
  render(<DraftHarness />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  await screen.findByRole('button', { name: '撤销优化' });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('先查看结果，保留原始数据。');
  fireEvent.click(screen.getByRole('button', { name: '撤销优化' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('嗯先看一下结果，别改数据');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByLabelText('优化选项')).toBeNull();
  expect(refineDraft).toHaveBeenCalledWith('嗯先看一下结果，别改数据', { signal: expect.any(AbortSignal) });
  expect(refineDraft).toHaveBeenCalledTimes(1);
});

test('a pending refinement does not replace a newly edited draft', async () => {
  let complete!: (response: Response) => void;
  refineDraft.mockReset().mockImplementation(() => new Promise<Response>(resolve => { complete = resolve; }));
  const replaceDraft = vi.fn(() => false);
  const { rerender } = render(<DraftRefinementButton draft="旧草稿" disabled={false} replaceDraft={replaceDraft} />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  rerender(<DraftRefinementButton draft="我又写了新的要求" disabled={false} replaceDraft={replaceDraft} />);
  await act(async () => { complete(Response.json({ text: '优化后的旧草稿' })); });
  expect(replaceDraft).not.toHaveBeenCalled();
  expect(refineDraft.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.queryByRole('button', { name: '撤销优化' })).toBeNull();
});

test('a failed or unchanged rewrite keeps the input intact', async () => {
  refineDraft.mockReset().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json({ text: '嗯先看一下结果，别改数据' }));
  render(<DraftHarness />);
  for (const status of ['优化失败', '无需调整']) {
    fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
    await screen.findByText(status);
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('嗯先看一下结果，别改数据');
  }
});
