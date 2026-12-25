import assert from 'node:assert/strict';

import { fireEvent, render, screen } from '@testing-library/react';
import { test, vi } from 'vitest';

import MarkdownPreview from '@/modules/code-editor/markdown/MarkdownPreview';
import { PaletteOpsProvider, usePaletteOpsRegister } from '@/modules/command-palette';

function renderPreview(content: string, documentPath = '/workspace/研究/docs/chapter.md') {
  const openFileInEditor = vi.fn();
  const openDirectory = vi.fn();
  function Preview() {
    usePaletteOpsRegister({ openFileInEditor, openDirectory });
    return <MarkdownPreview content={content} documentPath={documentPath} />;
  }
  render(<PaletteOpsProvider><Preview /></PaletteOpsProvider>);
  return { openFileInEditor, openDirectory };
}

test('relative links use the open document as their base and stay in the editor', () => {
  const { openFileInEditor } = renderPreview('[图表](<../结果/压力 对照.pdf#page=2>)');
  const link = screen.getByRole('link', { name: '图表' });

  assert.equal(link.hasAttribute('target'), false);
  assert.equal(fireEvent.click(link), false);
  assert.deepEqual(openFileInEditor.mock.calls, [['/workspace/研究/结果/压力 对照.pdf', null]]);
});

test('absolute file links and file line references use the in-app editor', () => {
  const { openFileInEditor } = renderPreview('[图片](/workspace/figures/%E5%9B%BE.png) [下一节](guide.md:12)');
  assert.equal(fireEvent.click(screen.getByRole('link', { name: '图片' })), false);
  assert.equal(fireEvent.click(screen.getByRole('link', { name: '下一节' })), false);
  assert.deepEqual(openFileInEditor.mock.calls, [
    ['/workspace/figures/图.png', null],
    ['/workspace/研究/docs/guide.md', 12],
  ]);
});

test('directory links use the files tab and web or document links keep browser navigation', () => {
  const { openFileInEditor, openDirectory } = renderPreview(
    '[目录](../reports/) [网址](https://example.com/report.pdf) [外站](//example.com/doc) [邮件](mailto:user@example.com) [本节](#section)',
  );
  assert.equal(fireEvent.click(screen.getByRole('link', { name: '目录' })), false);
  assert.deepEqual(openDirectory.mock.calls, [['/workspace/研究/reports']]);
  for (const name of ['网址', '外站', '邮件']) {
    assert.equal(screen.getByRole('link', { name }).getAttribute('target'), '_blank');
  }
  assert.equal(screen.getByRole('link', { name: '本节' }).getAttribute('target'), null);
  assert.equal(openFileInEditor.mock.calls.length, 0);
});
