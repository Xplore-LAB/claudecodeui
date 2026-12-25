import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import i18next from 'i18next';
import { I18nextProvider } from 'react-i18next';
import { expect, test, vi } from 'vitest';

import common from '@/modules/i18n/locales/en/common.json';
import { withNotes } from '@/modules/paper-library/evidenceStore';
import { WorkspaceCitationPanel } from '@/modules/paper-library/WorkspaceCitationPanel';
import type { PaperEvidenceNote } from '@/shared/types';

vi.mock('@/modules/paper-library/evidenceStore', () => ({ withNotes: vi.fn() }));

test('search retains its result order while navigating between cited notes', async () => {
  const i18n = i18next.createInstance();
  await i18n.init({ lng: 'en', defaultNS: 'common', resources: { en: { common } } });
  const sample = { edition: 'v1', title: 'Paper', category: 'limitation' } as const;
  const notes: PaperEvidenceNote[] = [
    { ...sample, id: 'a', page: 27, quote: 'A sensor records the event.', comment: 'Requires calibration.', savedAt: 2 },
    { ...sample, id: 'b', page: 29, quote: 'The trial used a single sensor.', comment: 'Only one trial.', savedAt: 3 },
    { ...sample, id: 'c', page: 30, quote: 'The operator reviewed the transition.', comment: 'Look for agreement.', category: 'method', savedAt: 4 },
  ];
  vi.mocked(withNotes).mockResolvedValue(notes);

  function Notebook() {
    const [tab, setTab] = useState<'notes' | 'citation'>('notes');
    const [page, setPage] = useState(27);
    return <WorkspaceCitationPanel edition="v1" source={{ projectId: 'test', path: 'paper.pdf' }}
      page={page} comments={['Original PDF comment']} target="zh-CN" tab={tab} setTab={setTab}
      onNavigate={(note) => { setPage(note.page); setTab('citation'); }} />;
  }

  render(<I18nextProvider i18n={i18n}><Notebook /></I18nextProvider>);
  const search = screen.getByRole('textbox', { name: 'Find in notes' });
  await screen.findByText('Requires calibration.');
  fireEvent.change(search, { target: { value: 'ＳＥＮＳＯＲ Limitation' } });
  expect(screen.getByText('2 matching notes')).toBeTruthy();
  expect(screen.queryByText('Look for agreement.')).toBeNull();

  fireEvent.submit(screen.getByRole('search'));
  expect(screen.getByText('Page 29')).toBeTruthy();
  expect(screen.getByText('Note 1 / 2')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Previous note' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('Only one trial.')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Next note' }));
  expect(screen.getByText('Page 27')).toBeTruthy();
  expect(screen.getByText('Note 2 / 2')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Next note' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Previous note' }));
  expect(screen.getByText('Page 29')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Note 1 / 2' }));
  const retainedSearch = screen.getByRole('textbox', { name: 'Find in notes' }) as HTMLInputElement;
  expect(retainedSearch.value).toBe('ＳＥＮＳＯＲ Limitation');
  fireEvent.change(retainedSearch, { target: { value: 'Original PDF' } });
  expect(screen.getByText('Original PDF comment')).toBeTruthy();
  fireEvent.change(retainedSearch, { target: { value: 'nonexistent' } });
  expect(screen.getByText('No matching notes. Try a different keyword.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(screen.getByText('Look for agreement.')).toBeTruthy();
});
