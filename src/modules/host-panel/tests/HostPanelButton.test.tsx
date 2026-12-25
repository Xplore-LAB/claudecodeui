import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { HostPanelButton } from '@/modules/host-panel';
import { manageHostPanel } from '@/shared/api';

vi.mock('@/shared/api', () => ({
  readHostSnapshot: async () => ({host:'test-node',time:1,cpu:33,gpu:null,memory:{total:8,used:2},disk:{total:10,used:5}}),
  manageHostPanel: vi.fn().mockResolvedValue(undefined),
}));

test('the dashboard opens Cockpit on demand and revokes the session on return', async () => {
  vi.mocked(manageHostPanel).mockResolvedValue(undefined);
  render(<HostPanelButton />);
  fireEvent.click(screen.getByRole('button', {name:'服务器管理'}));
  await screen.findByText('33%');
  expect(screen.getByText('暂无数据')).toBeTruthy();
  expect(screen.queryByTitle('Cockpit')).toBeNull();
  fireEvent.click(screen.getByText(/详细管理/));
  await screen.findByTitle('Cockpit');
  expect(manageHostPanel).toHaveBeenCalledWith('open');
  fireEvent.click(screen.getByLabelText('返回概览'));
  await waitFor(() => expect(manageHostPanel).toHaveBeenCalledWith('close'));
  expect(screen.queryByTitle('Cockpit')).toBeNull();
  fireEvent.click(screen.getByLabelText('关闭服务器管理'));
});
