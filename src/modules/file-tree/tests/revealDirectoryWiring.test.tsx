import assert from 'node:assert/strict';

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import type { Project } from '@/shared/types';

/**
 * Regression guard for the wiring, not the maths: a directory reference clicked
 * in the chat reaches the tree as the model wrote it — relative to the project
 * root — while every node here is keyed by its absolute path. Rendering the
 * real tree is what proves the two ends still meet.
 */

const ROOT = '/home/odoo/workspace/personal';

const tree = [
  {
    type: 'directory',
    name: 'decisions',
    path: `${ROOT}/decisions`,
    children: [{ type: 'file', name: '0001-first.md', path: `${ROOT}/decisions/0001-first.md` }],
  },
];

vi.mock('@/shared/api', () => ({
  api: {
    user: { savePreferences: async () => ({ ok: true }) },
    getFiles: async (_projectId: string, _options: unknown, revealDirectory?: string) => ({
      ok: true,
      json: async () => revealDirectory === '实验资料'
        ? [...tree, {
          type: 'directory',
          name: '实验资料',
          path: `${ROOT}/实验资料`,
          children: [{ type: 'file', name: '录音记录.docx', path: `${ROOT}/实验资料/录音记录.docx` }],
        }]
        : tree,
    }),
  },
}));

const { default: FileTree } = await import('@/modules/file-tree/FileTree');
await i18n.changeLanguage('en');

const project: Project = { projectId: 'p1', displayName: 'personal', fullPath: ROOT, path: ROOT };

beforeEach(() => localStorage.clear());

test('a relative directory reference expands that folder in the tree', async () => {
  render(<FileTree selectedProject={project} revealDirectory={{ path: 'decisions/' }} />);

  await waitFor(() => assert.ok(screen.getByText('decisions')));
  // Visible only because the folder was expanded for us.
  await waitFor(() => assert.ok(screen.getByText('0001-first.md')));
});

test('a folder nobody asked for stays closed', async () => {
  render(<FileTree selectedProject={project} revealDirectory={null} />);

  await waitFor(() => assert.ok(screen.getByText('decisions')));
  assert.equal(screen.queryByText('0001-first.md'), null);
});

test('an absolute link requests and expands a folder absent from the normal tree', async () => {
  const { rerender, unmount } = render(<FileTree selectedProject={project} />);
  await screen.findByText('decisions');
  assert.equal(screen.queryByText('实验资料'), null);

  rerender(<FileTree selectedProject={project} revealDirectory={{ path: `${ROOT}/实验资料/` }} />);
  assert.ok(await screen.findByText('录音记录.docx'));

  unmount();
  render(<FileTree selectedProject={project} />);
  assert.ok(await screen.findByText('录音记录.docx'));
});

test('search expands matches temporarily and normal browsing restores the saved folder state', async () => {
  const { unmount } = render(<FileTree selectedProject={project} />);
  const folder = await screen.findByRole('button', { name: 'decisions' });
  const search = screen.getByRole('textbox');

  fireEvent.change(search, { target: { value: '0001' } });
  assert.ok(screen.getByText('0001-first.md'));
  fireEvent.change(search, { target: { value: '' } });
  assert.equal(screen.queryByText('0001-first.md'), null);

  fireEvent.click(folder);
  unmount();

  const other = render(<FileTree selectedProject={{ ...project, projectId: 'p2' }} />);
  await screen.findByRole('button', { name: 'decisions' });
  assert.equal(screen.queryByText('0001-first.md'), null);
  other.unmount();

  render(<FileTree selectedProject={project} />);
  assert.ok(await screen.findByText('0001-first.md'));
});

test('a file action menu accepts a tap without opening the file', async () => {
  const openFile = vi.fn();
  render(<FileTree selectedProject={project} onFileOpen={openFile} />);
  fireEvent.click(await screen.findByRole('button', { name: 'decisions' }));

  const actions = screen.getByRole('button', { name: 'Actions for 0001-first.md' });
  fireEvent.click(actions);
  const menu = screen.getByRole('menu');
  assert.ok(within(menu).getByText('0001-first.md'));
  assert.ok(within(menu).getByRole('menuitem', { name: 'Download' }));
  assert.equal(openFile.mock.calls.length, 0);

  fireEvent.keyDown(menu, { key: 'Escape' });
  assert.equal(screen.queryByRole('menu'), null);
  assert.equal(document.activeElement, actions);
});

test('folder refresh is directly accessible and preserves expanded directories', async () => {
  render(<FileTree selectedProject={project} revealDirectory={{ path: 'decisions/' }} />);
  await screen.findByText('0001-first.md');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  assert.ok(await screen.findByText('0001-first.md'));
});

test('type and path filters compose, count only matching files and restore the original tree', async () => {
  render(<FileTree selectedProject={project} />);
  await screen.findByText('decisions');
  const input = screen.getByRole<HTMLInputElement>('textbox');
  fireEvent.click(screen.getByRole('button', { name: 'Docs' }));
  assert.ok(screen.getByText('1 found'));
  fireEvent.change(input, { target: { value: '.\\DECISIONS\\0001' } });
  assert.ok(screen.getByText('0001-first.md'));
  fireEvent.click(screen.getByRole('button', { name: 'Images' }));
  assert.ok(screen.getByText('0 found'));
  assert.equal(screen.queryByText('decisions'), null);
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  assert.equal(input.value, '');
  assert.ok(screen.getByText('decisions'));
  assert.equal(screen.queryByText('0001-first.md'), null);
});

test('opening a directory-only hit shows its actual contents instead of an empty filtered branch', async () => {
  render(<FileTree selectedProject={project} />);
  await screen.findByText('decisions');
  const input = screen.getByRole<HTMLInputElement>('textbox');
  fireEvent.change(input, { target: { value: 'decisions' } });
  assert.equal(screen.queryByText('0001-first.md'), null);
  fireEvent.click(screen.getByRole('button', { name: 'decisions' }));
  assert.equal(input.value, '');
  assert.ok(screen.getByText('0001-first.md'));
});

test('chat folder jumps take priority over filters and reset both type and text', async () => {
  const { rerender } = render(<FileTree selectedProject={project} />);
  await screen.findByText('decisions');
  fireEvent.click(screen.getByRole('button', { name: 'Images' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'photo' } });
  rerender(<FileTree selectedProject={project} revealDirectory={{ path: 'decisions/' }} />);
  assert.ok(await screen.findByText('0001-first.md'));
  assert.equal(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed'), 'true');
});
