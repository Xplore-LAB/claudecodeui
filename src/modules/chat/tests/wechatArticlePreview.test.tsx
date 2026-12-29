import assert from 'node:assert/strict';

import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, test, vi } from 'vitest';

import { Markdown } from '@/modules/chat/transcript/Markdown';
import { i18n } from '@/modules/i18n';

const fetchArticle = vi.fn();
const ARTICLE = 'https://mp.weixin.qq.com/s/Example-Test';
const ARTICLE_RESPONSE = {
  ok: true,
  json: async () => ({
    title: 'Original article',
    author: 'Original account',
    html: '<p>First paragraph</p><img src="https://mmbiz.qpic.cn/example" alt="Original figure" onerror="bad()"><script>bad()</script>',
  }),
};

vi.mock('@/shared/api', () => ({
  api: {
    wechatArticle: (...args: unknown[]) => fetchArticle(...args),
    user: { savePreferences: vi.fn().mockResolvedValue({ ok: true }) },
  },
}));

beforeAll(async () => {
  await i18n.changeLanguage('en');
  await i18n.loadNamespaces(['common', 'chat']);
});

beforeEach(() => {
  fetchArticle.mockReset();
});

test('a bare WeChat URL opens a lazy, sanitized full-screen article dialog', async () => {
  fetchArticle.mockResolvedValue(ARTICLE_RESPONSE);
  const view = render(<Markdown>{ARTICLE}</Markdown>);
  assert.equal(view.getByRole('link').getAttribute('href'), ARTICLE);
  assert.equal(fetchArticle.mock.calls.length, 0);
  const toggle = view.getByRole('button', { name: 'Read in chat' });
  fireEvent.click(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const dialog = view.getByRole('dialog', { name: 'WeChat article' });
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(view.container.contains(dialog), false);
  assert.ok(dialog.classList.contains('h-dvh'));
  assert.equal(view.getByRole('link', { name: 'Open original' }).getAttribute('href'), ARTICLE);
  const reader = await view.findByRole('document', { name: 'Original article' });
  assert.equal(fetchArticle.mock.calls[0][0], ARTICLE);
  assert.ok(view.getByText('Original account'));
  assert.match(reader.innerHTML, /First paragraph.*mmbiz\.qpic\.cn\/example/);
  assert.doesNotMatch(reader.innerHTML, /onerror|<script/);
  fireEvent.click(view.getByRole('button', { name: 'Close reader' }));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(view.queryByRole('dialog'), null);
  assert.equal(document.activeElement, toggle);
});

test('Escape closes the article reader and cancels a pending request', () => {
  fetchArticle.mockReturnValue(new Promise(() => {}));
  const view = render(<Markdown>{ARTICLE}</Markdown>);
  const toggle = view.getByRole('button', { name: 'Read in chat' });
  fireEvent.click(toggle);
  assert.equal(view.getByRole('status').textContent, 'Loading article…');
  const { signal } = fetchArticle.mock.calls[0][1] as { signal: AbortSignal };
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(signal.aborted, true);
  assert.equal(view.queryByRole('dialog'), null);
  assert.equal(document.activeElement, toggle);
});

test('a failed preview retains the original link and can be retried', async () => {
  fetchArticle.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce(ARTICLE_RESPONSE);
  const view = render(<Markdown>{`[微信原文](${ARTICLE})`}</Markdown>);
  fireEvent.click(view.getByRole('button', { name: 'Read in chat' }));
  await view.findByText('The article could not be loaded. You can open the original link.');
  assert.equal(view.getByRole('link', { name: '微信原文' }).getAttribute('target'), '_blank');
  fireEvent.click(view.getByRole('button', { name: 'Retry' }));
  await waitFor(() => assert.ok(view.getByRole('document', { name: 'Original article' })));
});

test('links on other hosts remain ordinary Markdown links', () => {
  const view = render(<Markdown>{'[Website](https://mp.weixin.qq.com.evil.test/s/example)'}</Markdown>);
  assert.ok(view.getByRole('link', { name: 'Website' }));
  assert.equal(view.queryByRole('button', { name: 'Read in chat' }), null);
});
