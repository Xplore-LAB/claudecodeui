import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { useVersionCheck } from '@/shared/hooks/useVersionCheck';
import { newerXploreVersion, parseXploreRelease } from '@/shared/utils';

vi.mock('@/shared/constants', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  APP_VERSION: '1.37.4-xplore.1',
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const next = {
  tag_name: 'v1.37.4-xplore.10', draft: false, prerelease: false, html_url: 'https://untrusted.invalid',
  assets: [{ name: 'CloudCLI-1.37.4-xplore.10-web.tar.gz' }, { name: 'SHA256SUMS' }],
};

test('Xplore versions compare every numeric component, including the revision', () => {
  expect(newerXploreVersion('1.37.4-xplore.10', '1.37.4-xplore.9')).toBe(true);
  expect(newerXploreVersion('1.37.5-xplore.1', '1.37.4-xplore.99')).toBe(true);
  for (const value of ['1.37.4-xplore.1', '1.37.4-xplore.0', '1.37.3-xplore.3', '9.0.0', '9.0.0-xplore.2-rc']) {
    expect(newerXploreVersion(value, '1.37.4-xplore.1')).toBe(false);
  }
});

test('reject unfinished and incompatible releases and pin the destination to the Xplore repository', () => {
  expect(parseXploreRelease(next)?.htmlUrl).toBe('https://github.com/Xplore-LAB/claudecodeui/releases/tag/v1.37.4-xplore.10');
  for (const changes of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.0.0' },
    { assets: [next.assets[1]] }, { assets: [next.assets[0]] }, { tag_name: 'v1.37.4-xplore.10/other' }]) {
    expect(parseXploreRelease({ ...next, ...changes })).toBeNull();
  }
});

test('sidebar and About share the latest release across retry and temporary outages', async () => {
  const release = vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(Response.json(next))
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url === '/health'
    ? Promise.resolve(Response.json({ version: '1.37.4-xplore.1' }))
    : release(url, init));
  const sidebar = renderHook(useVersionCheck);
  const about = renderHook(useVersionCheck);
  await waitFor(() => expect(sidebar.result.current.status).toBe('unavailable'));
  expect(release).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledWith('https://api.github.com/repos/Xplore-LAB/claudecodeui/releases/latest',
    expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' }));
  await act(async () => { await Promise.all([about.result.current.checkNow(), sidebar.result.current.checkNow()]); });
  expect(release).toHaveBeenCalledTimes(2);
  expect(sidebar.result.current.updateAvailable).toBe(true);
  expect(about.result.current.status).toBe('ready');
  await act(async () => { await about.result.current.checkNow(); });
  expect(sidebar.result.current.status).toBe('unavailable');
  expect(sidebar.result.current.updateAvailable).toBe(true);
  expect(about.result.current.restartRequired).toBe(false);
});
