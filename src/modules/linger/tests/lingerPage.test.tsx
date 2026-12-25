import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '@/shared/api';
import { i18n } from '@/modules/i18n';
import { LingerPage } from '@/modules/linger';

function reply(body: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
}

function renderLinger() {
  return render(<I18nextProvider i18n={i18n}><MemoryRouter initialEntries={['/linger']}><Routes>
    <Route path="/linger/:section?" element={<LingerPage />} />
  </Routes></MemoryRouter></I18nextProvider>);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Linger workspace', () => {
  it('opens the linked workspace from a fresh CloudCLI session without showing a Linger login', async () => {
    vi.spyOn(api.linger, 'status').mockImplementation(() => reply({
      online: true, localOrigin: 'http://localhost:3000', autoConnect: true,
    }));
    vi.spyOn(api.linger, 'tenants')
      .mockImplementationOnce(() => reply({}, 401))
      .mockImplementationOnce(() => reply({ items: [{ id: 'tenant_one', name: 'Linked workspace' }] }));
    const connect = vi.spyOn(api.linger, 'connect').mockImplementation(() => reply({ connected: true }));
    const login = vi.spyOn(api.linger, 'login');
    vi.spyOn(api.linger, 'rooms').mockImplementation(() => reply({ items: [] }));
    vi.spyOn(api.linger, 'anotherMe').mockImplementation(() => reply({ room_id: 'room_one' }));
    vi.spyOn(api.linger, 'messages').mockImplementation(() => reply({ items: [] }));
    vi.spyOn(api.linger, 'runStatuses').mockImplementation(() => reply({ items: [] }));

    renderLinger();
    await screen.findByRole('textbox', { name: 'Linger message' });
    expect(connect).toHaveBeenCalledTimes(1);
    expect(login).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out of Linger' })).toBeNull();
  });

  it('requires a distinct Linger login and sends a real Room request through the API helper', async () => {
    let connected = false;
    vi.spyOn(api.linger, 'status').mockImplementation(() => reply({ online: true, localOrigin: 'http://localhost:3000', autoConnect: false }));
    vi.spyOn(api.linger, 'tenants').mockImplementation(() => connected ? reply({ items: [{ id: 'tenant_one', name: 'Owner workspace' }] })
      : reply({ error: { code: 'LINGER_SESSION_REQUIRED', message: 'Sign in to Linger' } }, 401));
    const login = vi.spyOn(api.linger, 'login').mockImplementation(() => {
      connected = true;
      return reply({ connected: true });
    });
    vi.spyOn(api.linger, 'rooms').mockImplementation(() => reply({ items: [{ id: 'room_one', name: 'Linger', kind: 'direct' }] }));
    vi.spyOn(api.linger, 'anotherMe').mockImplementation(() => reply({ room_id: 'room_one' }));
    vi.spyOn(api.linger, 'messages').mockImplementation(() => reply({ items: [] }));
    vi.spyOn(api.linger, 'runStatuses').mockImplementation(() => reply({ items: [] }));
    const send = vi.spyOn(api.linger, 'send').mockImplementation(() => reply({ id: 'message_one' }));

    renderLinger();
    fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'owner@linger.local' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect to Linger' }));
    expect(login).toHaveBeenCalledWith('owner@linger.local', 'test-password');
    const composer = await screen.findByRole('textbox', { name: 'Linger message' });
    fireEvent.change(composer, { target: { value: 'Test message' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith('room_one', expect.stringContaining('Test message'), expect.any(String)));
    expect(send.mock.calls[0][1]).toContain('Use the message send tool');
    expect(screen.getByRole('link', { name: 'Wiki' }).getAttribute('href')).toBe('/linger/wiki?room=room_one');
  });

  it('localizes the outage and return controls without requesting credentials or reloading when the language changes', async () => {
    const status = vi.spyOn(api.linger, 'status').mockImplementation(() => reply({ online: false }));
    await i18n.changeLanguage('zh-CN');
    renderLinger();
    expect((await screen.findByRole('alert')).textContent).toContain('CloudCLI 无法连接本机的 Linger 服务');
    expect(screen.getByRole('link', { name: '返回 CloudCLI' })).toBeTruthy();
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(screen.getByRole('alert').textContent).toContain('CloudCLI could not reach the local Linger service');
    expect(screen.getByRole('link', { name: 'Back to CloudCLI' })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(status).toHaveBeenCalledTimes(1);
  });
});
