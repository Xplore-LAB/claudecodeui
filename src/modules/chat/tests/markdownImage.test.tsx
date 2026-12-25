import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';

const readFileBlob = vi.fn();
vi.mock('@/shared/api', () => ({
  api: {
    readFileBlob: (...args: unknown[]) => readFileBlob(...args),
  },
}));

/**
 * Chat markdown that references an image by workspace path has to be fetched
 * through the authenticated files route: a bare <img src="imagenes/x.png">
 * resolves against the web origin and 404s. Web URLs keep loading directly.
 */

const OBJECT_URL = 'blob:mock-image';
// jsdom has no object URLs at all, so these are stubbed for the whole file
// rather than restored per test: React's unmount cleanup, which revokes the
// URL, runs from the setup file's afterEach after this file's hooks.
const createObjectURL = vi.fn(() => OBJECT_URL);
const revokeObjectURL = vi.fn();
URL.createObjectURL = createObjectURL;
URL.revokeObjectURL = revokeObjectURL;

beforeEach(() => {
  readFileBlob.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
});

const renderInProject = (markdown: string, projectId: string | null = 'project-1') =>
  render(
    <MarkdownWorkspaceContext.Provider value={{ projectId }}>
      <Markdown>{markdown}</Markdown>
    </MarkdownWorkspaceContext.Provider>,
  );

test('a workspace image path is fetched through the project files route and shown as a blob', async () => {
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });

  const { findByRole } = renderInProject('Aquí la tienes:\n\n![gato naranja](imagenes/gato.png)\n');

  const img = (await findByRole('img')) as HTMLImageElement;
  assert.equal(img.getAttribute('src'), OBJECT_URL);
  assert.equal(img.alt, 'gato naranja');
  assert.equal(readFileBlob.mock.calls.length, 1);
  assert.deepEqual(readFileBlob.mock.calls[0].slice(0, 2), ['project-1', 'imagenes/gato.png']);
});

test('a leading ./ is dropped before asking the server', async () => {
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });

  const { findByRole } = renderInProject('![captura](./out/captura.png)');

  await findByRole('img');
  assert.equal(readFileBlob.mock.calls[0][1], 'out/captura.png');
});

test('web URLs are left to the browser', () => {
  const { getByRole } = renderInProject('![logo](https://example.com/logo.png)');

  const img = getByRole('img') as HTMLImageElement;
  assert.equal(img.getAttribute('src'), 'https://example.com/logo.png');
  assert.equal(readFileBlob.mock.calls.length, 0);
});

test.each(['sandbox:/repo', 'file:///repo', '/repo'])('local image URL %s keeps the project file check', async (prefix) => {
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });
  const { findByRole } = renderInProject(`![整页](${prefix}/图%20%231.png)`);
  await findByRole('img');
  assert.deepEqual(readFileBlob.mock.calls[0].slice(0, 2), ['project-1', '/repo/图 #1.png']);
});

test.each(['sandbox://example.org/a.png', 'file://example.org/a.png', 'javascript:alert(1)'])(
  'unapproved image source %s is not loaded',
  (src) => {
    const { queryByRole } = renderInProject(`![outside](${src})`);
    assert.equal(queryByRole('img'), null);
    assert.equal(readFileBlob.mock.calls.length, 0);
  },
);

test('blocked images explain the project restriction without issuing another request', async () => {
  readFileBlob.mockResolvedValue({ ok: false, status: 403 });
  const { findByText, queryByRole } = renderInProject('![整页对比](/outside/slide.png)');
  await findByText('整页对比');
  await findByText(/imageAccessDenied/);
  assert.equal(queryByRole('img'), null);
  assert.equal(readFileBlob.mock.calls.length, 1);
});

test('a retry reloads the same file in the same project when an export is ready', async () => {
  readFileBlob.mockResolvedValueOnce({ ok: false, status: 404 })
    .mockResolvedValueOnce({ ok: true, blob: async () => new Blob(['png']) });
  const { findByText, findByRole } = renderInProject('![局部对比](deliverables/slide.png)');
  await findByText(/imageNotFound/);
  fireEvent.click(await findByRole('button', { name: /retryImage/ }));
  await findByRole('img');
  assert.deepEqual(readFileBlob.mock.calls.map(args => args.slice(0, 2)), [
    ['project-1', 'deliverables/slide.png'], ['project-1', 'deliverables/slide.png'],
  ]);
});

test('a missing file falls back to the alt text instead of a broken image', async () => {
  readFileBlob.mockResolvedValue({ ok: false, blob: async () => new Blob() });

  const { findByText, queryByRole } = renderInProject('![gato](imagenes/nada.png)');

  await findByText('gato');
  assert.equal(queryByRole('img'), null);
});

test('without a project the path cannot be resolved and the alt text is shown', async () => {
  const { findByText } = renderInProject('![gato](imagenes/gato.png)', null);

  await findByText('gato');
  assert.equal(readFileBlob.mock.calls.length, 0);
});

test('the image is revoked when the markdown unmounts', async () => {
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => new Blob(['png']) });

  const { findByRole, unmount } = renderInProject('![gato](imagenes/gato.png)');
  await findByRole('img');
  unmount();

  await waitFor(() => assert.equal(revokeObjectURL.mock.calls[0]?.[0], OBJECT_URL));
});
