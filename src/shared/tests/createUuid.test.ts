import { afterEach, expect, test, vi } from 'vitest';

import { createUuid } from '@/shared/utils';

afterEach(() => vi.unstubAllGlobals());

test('uses the browser’s native UUID generator when available', () => {
  const id = 'f783ac4d-d034-4299-8fc8-58155ba28673';
  const randomUUID = vi.fn(() => id);
  vi.stubGlobal('crypto', { randomUUID });

  expect(createUuid()).toBe(id);
  expect(randomUUID).toHaveBeenCalledOnce();
});

test('builds a v4 UUID from cryptographic random bytes on plain HTTP', () => {
  const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(0xff));
  vi.stubGlobal('crypto', { getRandomValues });

  expect(createUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  expect(getRandomValues).toHaveBeenCalledWith(expect.any(Uint8Array));
});
