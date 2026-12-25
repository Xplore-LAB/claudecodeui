import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { useCodeEditorDocument } from '@/modules/code-editor/hooks/useCodeEditorDocument';
import { api } from '@/shared/api';

vi.mock('@/shared/api', () => ({
  api: { readFile: vi.fn(), saveFile: vi.fn() },
}));

test('routes Excel workbooks to preview and prevents text-editor writes', async () => {
  const { result } = renderHook(() => useCodeEditorDocument({
    file: { name: '升降负荷.XLSX', path: '/workspace/升降负荷.XLSX', projectId: 'project' },
  }));

  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.previewKind).toBe('spreadsheet');
  expect(result.current.isBinary).toBe(false);
  expect(api.readFile).not.toHaveBeenCalled();

  await act(async () => result.current.handleSave());
  expect(api.saveFile).not.toHaveBeenCalled();
});
