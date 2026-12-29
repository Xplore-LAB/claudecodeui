import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, expect, test, vi } from 'vitest';

import ChatExportMenu from '@/modules/chat/transcript/ChatExportMenu';
import { downloadTranscriptExport } from '@/modules/chat/utils/chatExport';
import { i18n } from '@/modules/i18n';
import type { ChatMessage } from '@/shared/types';

vi.mock('@/modules/chat/utils/chatExport', () => ({ downloadTranscriptExport: vi.fn() }));
beforeAll(async () => { await i18n.loadNamespaces(['common', 'chat']); });

const latest: ChatMessage = { type: 'user', content: 'Last page', timestamp: '2026-08-01T12:00:00Z' };
const complete = [{ ...latest, content: 'First page', timestamp: '2026-08-01T10:00:00Z' }, latest];

test.each(['failed', 'empty'])('a %s history request never downloads the visible tail and can be retried', async result => {
  const load = vi.fn(async () => complete);
  if (result === 'empty') load.mockResolvedValueOnce([]);
  else load.mockRejectedValueOnce(new Error('Offline'));
  vi.mocked(downloadTranscriptExport).mockClear();
  render(<ChatExportMenu messages={[latest]} createDiff={() => []} provider="codex" onLoadFullTranscript={load} />);
  fireEvent.click(screen.getByRole('button', { name: 'Export conversation' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Markdown/ }));
  const alert = await screen.findByRole('alert');
  expect(downloadTranscriptExport).not.toHaveBeenCalled();
  fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(downloadTranscriptExport).toHaveBeenCalledWith('markdown', expect.objectContaining({ messages: complete })));
  expect(downloadTranscriptExport).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('alert')).toBeNull();
});
