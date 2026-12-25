import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import { AuthProvider, useAuth } from '@/modules/auth/context/AuthContext';
import LoginForm from '@/modules/auth/LoginForm';

const makeToken = () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'HS256' })}.${encode({ iat: now, exp: now + 3600 })}.signature`;
};

function SessionProbe() {
  const { user } = useAuth();
  return user ? <span>signed in as {user.username}</span> : null;
}

function stubServer({ enabled = true, keyStatus = 200 } = {}) {
  const token = makeToken();
  const fetchMock = vi.fn(async (url: string, _options?: RequestInit) => {
    if (url === '/api/auth/status') {
      return Response.json({ needsSetup: false, accessKeyEnabled: enabled });
    }
    if (url === '/api/auth/key-login' && keyStatus !== 200) {
      return Response.json({ success: false, error: { code: 'AUTH_ACCESS_KEY_INVALID', message: 'Invalid access key' } }, { status: keyStatus });
    }
    if (url === '/api/auth/key-login' || url === '/api/auth/login') {
      return Response.json({ success: true, token, user: { id: 1, username: 'existing-user' } });
    }
    if (url === '/api/user/onboarding-status') return Response.json({ hasCompletedOnboarding: true });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<AuthProvider><LoginForm /><SessionProbe /></AuthProvider>);
  return { fetchMock, token };
}

describe('access key login', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('uses a masked key field and publishes the existing account session after login', async () => {
    const { fetchMock, token } = stubServer();
    const input = await screen.findByLabelText('Access key');
    expect(input.getAttribute('type')).toBe('password');
    expect(screen.queryByLabelText('Username')).toBeNull();
    fireEvent.change(input, { target: { value: 'example-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }));
    await screen.findByText('signed in as existing-user');
    expect(localStorage.getItem('auth-token')).toBe(token);
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/key-login', expect.objectContaining({
      method: 'POST', cache: 'no-store', body: JSON.stringify({ accessKey: 'example-key' }),
    }));
  });

  it.each([
    [401, 'Incorrect access key. Please try again.'],
    [429, 'Too many attempts. Please try again in 15 minutes.'],
  ])('keeps the form usable when key login returns %s', async (keyStatus, message) => {
    stubServer({ keyStatus });
    fireEvent.change(await screen.findByLabelText('Access key'), { target: { value: 'wrong-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open workspace' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(localStorage.getItem('auth-token')).toBeNull();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Open workspace' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('retains account login as a working alternative', async () => {
    const { fetchMock } = stubServer();
    await screen.findByLabelText('Access key');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with username and password' }));
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'existing-user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'existing-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign In' }));
    await screen.findByText('signed in as existing-user');
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
      body: JSON.stringify({ username: 'existing-user', password: 'existing-password' }),
    }));
  });

  it('keeps the account form when this installation has no access key', async () => {
    stubServer({ enabled: false });
    await screen.findByLabelText('Username');
    expect(screen.queryByLabelText('Access key')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in with access key' })).toBeNull();
  });
});
