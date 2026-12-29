import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { useServerHealth } from '@/shared/hooks/useServerHealth';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test('the running server controls the resource center even when a prebuilt Web client has different defaults', async () => {
  vi.stubEnv('VITE_HOST_PANEL', '0');
  const fetchHealth = vi.fn().mockResolvedValueOnce(Response.json({ version: '1.37.4-xplore.2', hostPanel: true }))
    .mockResolvedValueOnce(Response.json({ version: '1.37.4-xplore.2', hostPanel: false }));
  vi.stubGlobal('fetch', fetchHealth);
  const sidebar = renderHook(useServerHealth);
  const overview = renderHook(useServerHealth);
  await waitFor(() => expect(overview.result.current.hostPanel).toBe(true));
  expect(fetchHealth).toHaveBeenCalledTimes(1);
  expect(sidebar.result.current.hostPanel).toBe(true);
  vi.stubEnv('VITE_HOST_PANEL', '1');
  window.dispatchEvent(new Event('online'));
  await waitFor(() => expect(overview.result.current.hostPanel).toBe(false));
  expect(sidebar.result.current.hostPanel).toBe(false);
});
