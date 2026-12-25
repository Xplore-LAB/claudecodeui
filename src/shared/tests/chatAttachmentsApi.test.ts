import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { api, uploadChatAttachments } from '@/shared/api';

const attachment = { path: '/home/test/.cloudcli/assets/paper.pdf', name: 'paper.pdf', mimeType: 'application/pdf', size: 3 };
const fetchMock = vi.fn();
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => { localStorage.clear(); fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

test('chat uploads send multipart files without overriding the browser boundary and forward cancellation', async () => {
  fetchMock.mockResolvedValue(response({ attachments: [attachment] }));
  const file = new File(['pdf'], 'paper.pdf', { type: 'application/pdf' });
  const signal = new AbortController().signal;
  expect(await uploadChatAttachments([file], { signal })).toEqual([attachment]);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/assets/files');
  expect(options.body.getAll('files')).toEqual([file]);
  expect(options.headers['Content-Type']).toBeUndefined();
  expect(options.signal).toBe(signal);
});

test('failed and incomplete uploads reject before a composer can send a partial prompt', async () => {
  const files = [new File(['pdf'], 'paper.pdf')];
  fetchMock.mockResolvedValueOnce(response({ error: 'File too large' }, 400));
  await expect(uploadChatAttachments(files)).rejects.toThrow('File too large');
  for (const attachments of [[], [{ name: 'paper.pdf' }], [null]]) {
    fetchMock.mockResolvedValueOnce(response({ attachments }));
    await expect(uploadChatAttachments(files)).rejects.toThrow('incomplete result');
  }
});

test('terminal requests carry attachment descriptors in JSON while retaining the legacy text-only payload', async () => {
  fetchMock.mockImplementation(async () => response({ success: true }));
  const signal = new AbortController().signal;
  await api.terminalMessage('session/one', '', 'retry-1', { signal, attachments: [attachment] });
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/providers/sessions/session%2Fone/terminal-messages');
  expect(JSON.parse(options.body)).toEqual({ message: '', requestId: 'retry-1', attachments: [attachment] });
  expect(options.signal).toBe(signal);
  expect(options.attachments).toBeUndefined();
  await api.terminalMessage('session-one', 'hello', 'retry-2');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ message: 'hello', requestId: 'retry-2' });
});

test.each([200, 403, 413, 502])('an HTML upload response reports HTTP %s without exposing a JSON parser error', async (status) => {
  fetchMock.mockResolvedValue(new Response('<!DOCTYPE html><title>Gateway</title>', {
    status, headers: { 'Content-Type': 'text/html' },
  }));
  await expect(uploadChatAttachments([new File(['image'], 'photo.jpg', { type: 'image/jpeg' })]))
    .rejects.toMatchObject({ status, message: expect.stringContaining(`HTTP ${status}`) });
});
