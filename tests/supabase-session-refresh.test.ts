import { beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  refreshSession: vi.fn(),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: authMocks }),
}));

import { getSupabaseStudioAuth } from '../src/lib/supabase';

const session = (expiresAt: number, accessToken = 'old-access-token') => ({
  access_token: accessToken,
  refresh_token: 'refresh-token',
  expires_at: expiresAt,
  user: { id: 'user-1', email: 'user@example.test' },
});

describe('getSupabaseStudioAuth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refreshes a session that is expired or within the 60-second safety window', async () => {
    authMocks.getSession.mockResolvedValue({ data: { session: session(Math.floor(Date.now() / 1000) + 20) }, error: null });
    authMocks.refreshSession.mockResolvedValue({
      data: { session: session(Math.floor(Date.now() / 1000) + 3600, 'refreshed-access-token') },
      error: null,
    });

    await expect(getSupabaseStudioAuth()).resolves.toEqual({
      token: 'refreshed-access-token',
      user: { id: 'user-1', email: 'user@example.test' },
    });
    expect(authMocks.refreshSession).toHaveBeenCalledWith({ refresh_token: 'refresh-token' });
  });

  it('does not rotate a healthy session token unnecessarily', async () => {
    authMocks.getSession.mockResolvedValue({ data: { session: session(Math.floor(Date.now() / 1000) + 3600) }, error: null });

    await expect(getSupabaseStudioAuth()).resolves.toEqual({
      token: 'old-access-token',
      user: { id: 'user-1', email: 'user@example.test' },
    });
    expect(authMocks.refreshSession).not.toHaveBeenCalled();
  });

  it('returns null when there is no signed-in session', async () => {
    authMocks.getSession.mockResolvedValue({ data: { session: null }, error: null });

    await expect(getSupabaseStudioAuth()).resolves.toBeNull();
    expect(authMocks.refreshSession).not.toHaveBeenCalled();
  });

  it('surfaces refresh failures rather than forwarding an expired token', async () => {
    authMocks.getSession.mockResolvedValue({ data: { session: session(Math.floor(Date.now() / 1000) - 10) }, error: null });
    authMocks.refreshSession.mockResolvedValue({ data: { session: null }, error: new Error('Refresh token rejected') });

    await expect(getSupabaseStudioAuth()).rejects.toThrow('Refresh token rejected');
  });
});
