import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import CodeEditorWordPreview from '@/modules/code-editor/CodeEditorWordPreview';
import { useCodeEditorDocument } from '@/modules/code-editor/hooks/useCodeEditorDocument';
import { api } from '@/shared/api';

const file = { name: '录音记录.DOCX', path: '/workspace/实验资料/录音记录.DOCX', projectId: 'project' };

vi.mock('@/shared/api', () => ({
  api: { readFile: vi.fn(), readFileBlob: vi.fn(), saveFile: vi.fn() },
}));

vi.mock('mammoth', () => ({
  convertToHtml: async () => ({
    value: '<p>录音正文 <strong>重点</strong></p><a href="https://example.com">原始链接</a>',
  }),
}));

test('opens Word documents in preview mode and prevents text-editor writes', async () => {
  const { result } = renderHook(() => useCodeEditorDocument({ file }));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.previewKind).toBe('word');
  expect(api.readFile).not.toHaveBeenCalled();

  await act(async () => result.current.handleSave());
  expect(api.saveFile).not.toHaveBeenCalled();
});

test('shows converted Word content in an isolated preview and keeps external links inactive', async () => {
  vi.mocked(api.readFileBlob).mockResolvedValue(new Response(new Uint8Array([0x50, 0x4b])));
  render(<CodeEditorWordPreview file={file} projectId={file.projectId} />);

  const preview = await screen.findByTitle(file.name);
  expect(preview.getAttribute('sandbox')).toBe('');
  expect(preview.getAttribute('srcdoc')).toContain('<p>录音正文 <strong>重点</strong></p>');
  expect(preview.getAttribute('srcdoc')).not.toContain('href=');
});
