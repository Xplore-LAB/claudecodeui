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
  await screen.findByRole('dialog', { name: '整理任务预览' });
  expect(screen.getByRole('heading', { name: '整理任务预览' }).classList.contains('sr-only')).toBe(false);
  expect(screen.getByText('需要查看哪一份结果？')).toBeTruthy();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('嗯先看一下结果，别改数据');
  expect(refineDraft).toHaveBeenCalledWith('嗯先看一下结果，别改数据', 'organize', { signal: expect.any(AbortSignal) });
  fireEvent.click(screen.getByRole('button', { name: '应用改写' }));
  await screen.findByRole('button', { name: '撤销优化' });
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('先查看结果，保留原始数据。');
  fireEvent.click(screen.getByRole('button', { name: '撤销优化' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('嗯先看一下结果，别改数据');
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
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '应用改写' }).disabled).toBe(true);
  expect(screen.getByRole('status').textContent).toContain('草稿已变更');
  expect(screen.queryByRole('button', { name: '撤销优化' })).toBeNull();
});

test('light polish can be applied and undone in one step', async () => {
  refineDraft.mockReset().mockResolvedValue(Response.json({ text: '先看结果，别改数据。', questions: [] }));
  render(<DraftHarness />);
  fireEvent.click(screen.getByLabelText('优化选项'));
  fireEvent.click(screen.getByRole('button', { name: '轻度润色' }));
  await screen.findByRole('button', { name: '撤销优化' });
  expect(refineDraft).toHaveBeenCalledWith('嗯先看一下结果，别改数据', 'polish', { signal: expect.any(AbortSignal) });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '撤销优化' }));
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('嗯先看一下结果，别改数据');
});

test('offers a concise research hint, a separately opt-in pointer, and exact undo without an extra call', async () => {
  const source = 'deliverables/机器人叠衣_方法综述.md';
  const text = '先评价这篇综述，不要改原文。';
  refineDraft.mockReset().mockResolvedValue(Response.json({ text, focus: 'evidence', questions: [], source }));
  render(<DraftHarness />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  const selector = await screen.findByRole<HTMLSelectElement>('combobox');
  expect(selector.value).toBe('evidence');
  const pointer = screen.getByRole<HTMLInputElement>('checkbox');
  expect(pointer.checked).toBe(false);
  expect(screen.getByText(/请区分观察结果/).textContent).toContain(text);
  expect(screen.getByText(/请区分观察结果/).textContent).not.toContain(source);
  fireEvent.change(selector, { target: { value: 'review' } });
  expect(screen.queryByText(/请区分观察结果/)).toBeNull();
  fireEvent.click(pointer);
  const visible = screen.getByText(/请对照最相关/).textContent;
  expect(visible).toContain(source);
  fireEvent.click(screen.getByRole('button', { name: '应用改写' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe(visible);
  fireEvent.click(screen.getByRole('button', { name: '撤销优化' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('嗯先看一下结果，别改数据');
  expect(refineDraft).toHaveBeenCalledTimes(1);
});

test('a wrong suggestion can be removed before applying the plain edit', async () => {
  refineDraft.mockReset().mockResolvedValue(Response.json({ text: '只查看结果。', focus: 'design', source: 'PROJECT.md' }));
  render(<DraftHarness />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  const selector = await screen.findByRole('combobox');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(selector, { target: { value: 'general' } });
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '应用改写' }));
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('只查看结果。');
});

test('continuation uses only previous user intent locally and never sends transcript or role metadata', async () => {
  refineDraft.mockReset().mockResolvedValue(Response.json({ text: '继续', questions: [], focus: 'general' }));
  const replace = vi.fn((_expected: string, _edited: string) => true);
  render(<DraftRefinementButton draft="继续" disabled={false} replaceDraft={replace} projectId="project-1" messages={[
    { type: 'user', timestamp: 1, content: '私有研究假设 A' },
    { type: 'user', timestamp: 2, content: '比较文献综述中的方法，保留私有编号' },
    { type: 'assistant', timestamp: 3, content: '设计对照实验' },
  ]} />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  expect((await screen.findByRole<HTMLSelectElement>('combobox')).value).toBe('review');
  expect(refineDraft).toHaveBeenCalledWith('继续', 'organize', { signal: expect.any(AbortSignal) }, 'project-1');
  fireEvent.click(screen.getByRole('button', { name: '应用改写' }));
  expect(replace.mock.calls[0][1]).not.toContain('私有');
});

test('prompts use the draft language, even if UI language differs', async () => {
  const draft = 'Is this result sufficient?';
  const replace = vi.fn((_expected: string, _edited: string) => true);
  refineDraft.mockReset().mockResolvedValue(Response.json({ text: draft, focus: 'evidence' }));
  render(<DraftRefinementButton draft={draft} disabled={false} replaceDraft={replace} />);
  fireEvent.click(screen.getByRole('button', { name: '优化提示词' }));
  await screen.findByText(/Separate observations/);
  fireEvent.click(screen.getByRole('button', { name: '应用改写' }));
  expect(replace.mock.calls[0][1]).toMatch(/^Is this result sufficient\?\n\nSeparate observations/);
});
