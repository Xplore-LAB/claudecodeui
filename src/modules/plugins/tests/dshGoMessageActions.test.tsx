import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import { DshGoMessageActions } from '@/modules/plugins/DshGoMessageActions';
import { authenticatedFetch } from '@/shared/api';

vi.mock('@/shared/api', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  authenticatedFetch: vi.fn(),
}));

beforeAll(async () => { await i18n.loadNamespaces(['settings']); });

test('message actions explain oversized replies before asking to share them', async () => {
  const fetch = vi.mocked(authenticatedFetch);
  fetch.mockResolvedValueOnce(Response.json({
    allowedComposerActions: ['notes/save'],
    plugins: [{ pkg: 'notes', title: 'Notes', contributes: {
      'message.actions': [{ id: 'save', label: 'Save note', ready: true }],
    } }],
  }));
  render(<DshGoMessageActions sessionId="example" message={'中'.repeat(6000)} />);
  fireEvent.click(screen.getByRole('button', { name: 'DSH Go 消息操作' }));
  expect(await screen.findByText(/16 KiB/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save note' })).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'DSH Go 消息操作', expanded: true }));
  expect(screen.queryByText(/16 KiB/)).toBeNull();
});
