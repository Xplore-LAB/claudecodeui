import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { expect, test, vi } from 'vitest';

import { SidebarRemoteBrowserButton } from '@/modules/sidebar/SidebarRemoteBrowserButton';
import { getRemoteBrowserUrl } from '@/shared/api';

vi.mock('@/shared/api', () => ({
  getRemoteBrowserUrl: vi.fn(),
  supportsAndroidServerPicker: () => false,
}));

test('renews the connection ticket in the open viewer for its own iframe', async () => {
  const getUrl = vi.mocked(getRemoteBrowserUrl);
  getUrl.mockResolvedValueOnce('/vnc.html#first').mockResolvedValueOnce('/vnc.html#second');
  const { baseElement } = render(<SidebarRemoteBrowserButton t={((key: string) => key) as TFunction} />);

  fireEvent.click(screen.getByRole('button', { name: 'actions.remoteBrowser' }));
  const currentFrame = () => baseElement.querySelector('iframe');
  await waitFor(() => expect(currentFrame()?.getAttribute('src')).toBe('/vnc.html#first'));

  const data = 'cloudcli:remote-browser-reconnect';
  fireEvent(window, new MessageEvent('message', { data, origin: window.location.origin, source: window }));
  expect(getUrl).toHaveBeenCalledTimes(1);

  fireEvent(window, new MessageEvent('message', {
    data, origin: window.location.origin, source: currentFrame()?.contentWindow,
  }));
  await waitFor(() => expect(currentFrame()?.getAttribute('src')).toBe('/vnc.html#second'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(getUrl).toHaveBeenCalledTimes(2);
});
