import { render, screen } from '@testing-library/react';
import type { TFunction } from 'i18next';
import { expect, test, vi } from 'vitest';

import SidebarWebServerList from '@/modules/sidebar/SidebarWebServerList';
import { readWebServerDirectory } from '@/shared/api';

vi.mock('@/shared/api', () => ({ readWebServerDirectory: vi.fn() }));

const translate = ((_key: string, fallback: string) => fallback) as TFunction;

test('lists distinct web origins and excludes credential-bearing or non-HTTP destinations', async () => {
  vi.mocked(readWebServerDirectory).mockResolvedValue(new Response(JSON.stringify([
    { name: 'Primary', url: window.location.origin + '/cloudcli/' },
    { name: 'Secondary', url: 'https://second.example.test/cloudcli/' },
    { name: 'Duplicate', url: 'https://second.example.test/other/' },
    { name: 'Credentials', url: 'https://user:secret@other.example.test/' },
    { name: 'Invalid', url: 'javascript:void(0)' },
  ])));

  render(<SidebarWebServerList t={translate} />);
  const links = await screen.findAllByRole('link');
  expect(screen.getByText('Primary').closest('[aria-current]')?.getAttribute('aria-current')).toBe('true');
  expect(links).toHaveLength(1);
  expect(links[0].getAttribute('href')).toBe('https://second.example.test/other/');
  expect(links[0].getAttribute('rel')).toBe('noreferrer');
});
