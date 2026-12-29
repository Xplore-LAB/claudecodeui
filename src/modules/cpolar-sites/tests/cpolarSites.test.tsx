import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, test } from 'vitest';

import { CpolarSitesButton, LabStudioButton } from '@/modules/cpolar-sites';

function CurrentLocation() {
  const { pathname } = useLocation();
  return <span data-testid="current-path">{pathname}</span>;
}

test.each([true, false])('opens the Lab Studio shortcut directly over the current chat (compact=%s)', (compact) => {
  render(<MemoryRouter basename="/cloudcli" initialEntries={['/cloudcli/session/current']}>
    <LabStudioButton label="工作台" compact={compact} /><CurrentLocation />
  </MemoryRouter>);
  const button = screen.getByRole('button', { name: '工作台' });
  expect(screen.queryByTitle('Lab Studio')).toBeNull();
  fireEvent.click(button);
  expect(screen.queryByRole('searchbox')).toBeNull();
  const frame = screen.getByTitle('Lab Studio');
  expect(frame.getAttribute('src')).toBe('https://workspace.example.invalid/');
  expect(frame.getAttribute('sandbox')).toContain('allow-popups');
  expect(screen.getByRole('link', { name: '在新标签页打开工作台' }).getAttribute('href')).toBe(frame.getAttribute('src'));
  fireEvent.click(screen.getByRole('button', { name: '关闭站点' }));
  expect(screen.queryByTitle('Lab Studio')).toBeNull();
  expect(screen.getByTestId('current-path').textContent).toBe('/session/current');
  expect(button.getAttribute('aria-expanded')).toBe('false');
});

test('both sidebar layouts open and close the directory on the current session', () => {
  render(
    <MemoryRouter basename="/cloudcli" initialEntries={['/cloudcli/session/current']}>
      <CpolarSitesButton />
      <CpolarSitesButton compact />
      <CurrentLocation />
    </MemoryRouter>,
  );
  const buttons = screen.getAllByRole('button', { name: 'cpolar 站点' });
  expect(buttons).toHaveLength(2);
  for (const button of buttons) {
    fireEvent.click(button);
    expect(screen.getByRole('dialog', { name: 'cpolar 站点' })).toBeTruthy();
    expect(screen.getByTestId('current-path').textContent).toBe('/session/current');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  }
});

test('site buttons open an inline frame and keep the CloudCLI session underneath', () => {
  render(
    <MemoryRouter basename="/cloudcli" initialEntries={['/cloudcli/session/current']}>
      <CpolarSitesButton />
      <CurrentLocation />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  const search = screen.getByRole('searchbox', { name: '搜索站点' });
  fireEvent.change(search, { target: { value: 'KEV GUI' } });
  fireEvent.click(screen.getByRole('button', { name: /^KEV GUI/ }));
  const frame = screen.getByTitle(/^KEV GUI/);
  expect(frame.getAttribute('src')).toBe('https://tools.example.invalid/');
  expect(frame.getAttribute('sandbox')).not.toContain('allow-popups');
  expect(screen.getByTestId('current-path').textContent).toBe('/session/current');
  fireEvent.click(screen.getByRole('button', { name: '重新加载站点' }));
  expect(screen.getByTitle(/^KEV GUI/)).not.toBe(frame);
  fireEvent.click(screen.getByRole('button', { name: '返回站点列表' }));
  expect((screen.getByRole('searchbox', { name: '搜索站点' }) as HTMLInputElement).value).toBe('KEV GUI');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '氧负荷分析' } });
  fireEvent.click(screen.getByRole('button', { name: /^氧负荷分析/ }));
  expect(screen.getByTitle('氧负荷分析').getAttribute('src')).toBe('/cloudcli/oxygen-analysis');
  fireEvent.click(screen.getByRole('button', { name: '关闭站点' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('current-path').textContent).toBe('/session/current');
});

test('a site that denies embedding shows its restriction inside the dialog', () => {
  render(<MemoryRouter><CpolarSitesButton /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '/servers/' } });
  fireEvent.click(screen.getByRole('button', { name: /^Spark 服务器管理/ }));
  expect(screen.getByRole('status').textContent).toContain('限制');
  expect(screen.queryByTitle('Spark 服务器管理')).toBeNull();
});

test('each host appears once with its function folders collapsed', () => {
  render(<MemoryRouter><CpolarSitesButton /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  const host = screen.getByRole('button', {
    name: 'workspace', expanded: false, description: /本机工作台、工业科研应用、训练与任务入口/,
  });
  expect(host.getAttribute('title')).toBe('workspace.example.invalid');
  expect(screen.queryByRole('button', { name: '工作台与工具' })).toBeNull();
  expect(screen.getByRole('button', { name: 'tools', expanded: false, description: /决策对话、案例和研究资料库/ })).toBeTruthy();
  fireEvent.click(host);
  const contents = document.getElementById(host.getAttribute('aria-controls') ?? '');
  expect(contents).not.toBeNull();
  expect(within(contents!).getByRole('button', { name: '工业与科研', expanded: false })).toBeTruthy();
  expect(within(contents!).getByRole('button', { name: '训练、任务与资料', expanded: false })).toBeTruthy();
  fireEvent.click(within(contents!).getByRole('button', { name: '工作台与工具', expanded: false }));
  expect(within(contents!).getByRole('button', { name: /^Lab Studio/ })).toBeTruthy();
  expect(within(contents!).getByRole('button', { name: /^API 资源管理/ })).toBeTruthy();
  expect(within(contents!).queryByRole('button', { name: /^KEV GUI/ })).toBeNull();
  fireEvent.click(within(contents!).getByRole('button', { name: /^Lab Studio/ }));
  fireEvent.click(screen.getByRole('button', { name: '返回站点列表' }));
  fireEvent.click(screen.getByRole('button', { name: 'workspace', expanded: true }));
  expect(screen.queryByRole('button', { name: /^Lab Studio/ })).toBeNull();
  expect(screen.queryByRole('button', { name: '工作台与工具' })).toBeNull();
});

test.each([
  ['ComfyUI', 'comfy.example.invalid', 'ComfyUI', '/comfyui/'],
  ['通用流程', 'process.example.invalid', '空分三维 · 通用流程', '/asu/generic.html'],
  ['OCR', '/asu/process-panel/', 'DCS 流程图 OCR 看板', '/asu/process-panel/'],
  ['模型训练', '/training/', 'MiMo · 模型训练', '/mimo/train'],
])('shows one %s entry and resolves its previous address', (searchTerm, alias, name, path) => {
  render(<MemoryRouter><CpolarSitesButton /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  const search = screen.getByRole('searchbox');
  for (const value of [searchTerm, alias]) {
    fireEvent.change(search, { target: { value } });
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByText(name, { exact: true })).toBeTruthy();
    expect(within(items[0]).getByText(path, { exact: true })).toBeTruthy();
  }
});

test('filters by site name or path and shows an empty state', () => {
  render(<MemoryRouter><CpolarSitesButton /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  const search = screen.getByRole('searchbox', { name: '搜索站点' });
  fireEvent.change(search, { target: { value: '  COMFYUI  ' } });
  expect(screen.getByRole('button', { name: /^ComfyUI/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^氧负荷分析/ })).toBeNull();
  fireEvent.change(search, { target: { value: '/servers/' } });
  expect(screen.getByRole('button', { name: /^Spark 服务器管理/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^ComfyUI/ })).toBeNull();
  fireEvent.change(search, { target: { value: 'tools.example.invalid' } });
  expect(screen.getByRole('button', { name: /^KEV GUI/ })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'workspace.example.invalid' } });
  expect(screen.getByRole('button', { name: /^Lab Studio/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^KEV GUI/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'workspace', expanded: true })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^空分三维 · 装置 A/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^空分三维 · 通用流程/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^MiMo Studio/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^MiMo · 模型训练/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^智能体任务/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^实验档案/ })).toBeTruthy();
  fireEvent.change(search, { target: { value: 'no such site' } });
  expect(screen.getByRole('status').textContent).toBe('没有匹配的站点');
  fireEvent.click(screen.getByRole('button', { name: '关闭站点列表' }));
  fireEvent.click(screen.getByRole('button', { name: 'cpolar 站点' }));
  expect((screen.getByRole('searchbox', { name: '搜索站点' }) as HTMLInputElement).value).toBe('');
});
