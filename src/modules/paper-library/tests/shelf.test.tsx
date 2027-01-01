import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import '@/modules/i18n';
import { PaperDiscussion } from '@/modules/paper-library/PaperDiscussion';
import { useReadingHistory } from '@/modules/paper-library/hooks/useReadingHistory';
import { findPapers, paperReference, projectPapers, readingKey } from '@/modules/paper-library/utils/shelf';
import type { FileTreeNode, PaperLibraryEntry } from '@/shared/types';

const account = { id: 1 };
vi.mock('@/modules/auth', () => ({ useAuth: () => ({ user: account }) }));

const local: PaperLibraryEntry = { id: 'local', title: 'Reading', doi: '10.1234/Test', read: false,
  file: new File(['private-content'], 'research file.pdf') };
const saved: PaperLibraryEntry = { id: 'saved', title: 'Sample', read: true,
  workspace: { projectId: 'one', path: '研究/Sample.PDF', anchor: { page: 2 } } };
const files: FileTreeNode[] = [{ type: 'directory', name: '研究', path: '研究', children: [
  { type: 'file', name: 'Sample.PDF', path: '研究/Sample.PDF' },
  { type: 'file', name: 'Sample.pdf.bak', path: '研究/Sample.pdf.bak' },
] }];

afterEach(() => { localStorage.clear(); account.id = 1; });

test('project paths only reuse bookmarks and read status inside the same project', () => {
  const links = projectPapers(files, 'one', []);
  expect(links).toHaveLength(1);
  expect(readingKey(links[0])).toBe(readingKey(saved));
  expect(projectPapers(files, 'one', [saved, local])).toEqual([saved]);
  const other = projectPapers(files, 'two', [saved]);
  expect(other[0].read).toBe(false);
  expect(readingKey(other[0])).not.toBe(readingKey(saved));
});

test('search combines title, path and DOI, including pasted URLs and full-width characters', () => {
  expect(findPapers([local, saved], '研究 ＳＡＭＰＬＥ')).toEqual([saved]);
  expect(findPapers([local, saved], 'https://doi.org/10.1234/TEST')).toEqual([local]);
  expect(findPapers([local, saved], 'doi： 10.1234/test')).toEqual([local]);
  expect(findPapers([local, saved], 'file sample')).toEqual([]);
});

test('a bookmark resumes the previewed page and keeps the star without serializing a PDF or crossing accounts', () => {
  const key = readingKey(saved);
  const first = renderHook(() => useReadingHistory(key));
  act(() => first.result.current.onViewedPage(7, 10));
  act(() => first.result.current.star(key));
  act(() => first.result.current.onViewedPage(11, 10));
  first.unmount();
  const next = renderHook(() => useReadingHistory(key));
  expect(next.result.current.history[key]).toMatchObject({ position: { page: 7, total: 10 }, starred: true });
  account.id = 2;
  expect(renderHook(() => useReadingHistory(key)).result.current.history[key]).toBeUndefined();
});

test('only a project reference exposes a PDF path, and a refused handoff retains the question', async () => {
  expect(paperReference(saved, 5)).toMatchObject({ pdf: saved.workspace!.path, page: 5 });
  const draft = vi.fn(() => false);
  render(<PaperDiscussion papers={[local, saved]} onDraft={draft} onClose={vi.fn()} />);
  const field = await screen.findByRole('textbox');
  fireEvent.change(field, { target: { value: 'Compare assumptions' } });
  expect(draft).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Add to current draft' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByDisplayValue('Compare assumptions')).toBeTruthy();
  expect(draft).toHaveBeenCalledTimes(1);
  const prompt = String(draft.mock.calls.flat()[0]);
  expect(prompt).toContain('研究/Sample.PDF');
  expect(prompt).toContain('"local":true');
  expect(prompt).not.toMatch(/private-content|research file/);
});
