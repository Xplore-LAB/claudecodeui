import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import FileChangeItem from '@/modules/git-panel/changes/FileChangeItem';

beforeAll(async () => { await i18n.loadNamespaces(['git']); });

test('select, expand, open and discard use separate controls for the same path', () => {
  const select = vi.fn(), open = vi.fn(), expand = vi.fn(), discard = vi.fn();
  render(<FileChangeItem filePath="app.ts" status="M" isMobile isExpanded={false} isSelected={false}
    wrapText onToggleSelected={select} onToggleExpanded={expand} onOpenFile={open}
    onToggleWrapText={vi.fn()} onRequestFileAction={discard} />);
  const checkbox = screen.getByRole('checkbox', { name: 'app.ts' });
  fireEvent.click(checkbox.closest('label')!);
  expect(select).toHaveBeenCalledExactlyOnceWith('app.ts');
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  expect(expand).toHaveBeenCalledExactlyOnceWith('app.ts');
  fireEvent.click(screen.getByRole('button', { name: 'app.ts' }));
  expect(open).toHaveBeenCalledExactlyOnceWith('app.ts');
  expect(discard).not.toHaveBeenCalled();
});
