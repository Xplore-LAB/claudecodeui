import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import type * as ApiModule from '@/shared/api';
import { api } from '@/shared/api';
import PinnedReferencesMenu from '@/modules/project-workspace/PinnedReferencesMenu';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return { ...actual, api: { ...actual.api, projectPlan: vi.fn() } };
});

test('conversation header menu loads and opens a pinned project file', async () => {
  vi.mocked(api.projectPlan).mockResolvedValue(new Response(JSON.stringify({ data: { plan: {
    goal: '', notes: '', tasks: [], revision: 1, updatedAt: null,
    pinnedReferences: [{ id: 'route', title: 'Technical route', path: 'research/technical_route.md' }],
  } } })));
  const onOpenFile = vi.fn();
  render(<PinnedReferencesMenu projectId="project-1" onOpenFile={onOpenFile} />);

  const summary = await screen.findByLabelText('projectOverview.openPinnedReferences');
  fireEvent.click(summary);
  fireEvent.click(await screen.findByRole('button', { name: 'Technical route' }));
  await waitFor(() => expect(onOpenFile).toHaveBeenCalledWith('research/technical_route.md'));
});
