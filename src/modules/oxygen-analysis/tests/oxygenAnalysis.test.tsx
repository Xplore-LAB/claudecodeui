import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api } from '@/shared/api';
import type * as ApiModule from '@/shared/api';
import { OxygenAnalysisPage } from '@/modules/oxygen-analysis';

vi.mock('@/shared/api', async (importOriginal) => {
  const actual = await importOriginal<typeof ApiModule>();
  return { ...actual, api: { ...actual.api, readFile: vi.fn() } };
});

beforeEach(() => vi.mocked(api.readFile).mockReset());
afterEach(() => vi.restoreAllMocks());

test('page loads the HTML only through authenticated file access and keeps the iframe responsive', async () => {
  const html = '<!doctype html><script id="case-data" type="application/json">{}</script>';
  vi.mocked(api.readFile).mockResolvedValue(new Response(JSON.stringify({ content: html })));
  render(<MemoryRouter><OxygenAnalysisPage /></MemoryRouter>);
  const frame = await screen.findByTitle('氧负荷案例交互分析');
  expect(api.readFile).toHaveBeenCalledWith('c744b6f0-1844-4361-932c-1c626541fb40', 'experiments/asu-operation-inference/web/oxygen-review/index.html');
  expect(frame.getAttribute('srcdoc')).toBe(html);
  expect(frame.getAttribute('src')).toBeNull();
  expect(frame.className).toContain('flex-1');
});

test('a rejected file read shows the API error and never embeds a document', async () => {
  vi.mocked(api.readFile).mockResolvedValue(new Response(JSON.stringify({ error: 'Access denied' }), { status: 401 }));
  render(<MemoryRouter><OxygenAnalysisPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Access denied'));
  expect(screen.queryByTitle('氧负荷案例交互分析')).toBeNull();
});

test('unexpected file content is not executed', async () => {
  vi.mocked(api.readFile).mockResolvedValue(new Response(JSON.stringify({ content: '<h1>wrong document</h1>' })));
  render(<MemoryRouter><OxygenAnalysisPage /></MemoryRouter>);
  expect((await screen.findByRole('alert')).textContent).toContain('分析页面尚未生成');
  expect(screen.queryByTitle('氧负荷案例交互分析')).toBeNull();
});
