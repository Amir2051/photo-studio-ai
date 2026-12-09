// Supabase client for Minu Studio (project texgwxmizyxsdzcfsjpo).
// The publishable/anon key is public by design; Row Level Security on the
// Minu Studio tables is what actually protects the data.
import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://texgwxmizyxsdzcfsjpo.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_fBFeavpYj1CI4L-lTAVj2Q_V41qHK2Z';

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

export const supabase = supabaseConfigured ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY) : null;

export type SupabaseStudioAuth = {
  token: string;
  user: { id: string; email: string | null };
};

/**
 * Returns one consistent token/user pair. Refresh only when the access token is
 * expired or within 60 seconds of expiry; refreshing on every iframe request
 * would rotate refresh tokens unnecessarily and create concurrency hazards.
 */
export async function getSupabaseStudioAuth(): Promise<SupabaseStudioAuth | null> {
  if (!supabase) return null;
  const { data: initial, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  let session = initial.session;
  if (!session) return null;

  const expiresSoon = !session.expires_at || session.expires_at <= Math.floor(Date.now() / 1000) + 60;
  if (expiresSoon) {
    const { data: refreshed, error: refreshError } = await supabase.auth.refreshSession({
      refresh_token: session.refresh_token,
    });
    if (refreshError) throw refreshError;
    session = refreshed.session;
    if (!session) return null;
  }

  return {
    token: session.access_token,
    user: { id: session.user.id, email: session.user.email ?? null },
  };
}

/** Returns a fresh Supabase access token for the currently signed-in user. */
export async function getSupabaseAccessToken(): Promise<string | null> {
  return (await getSupabaseStudioAuth())?.token ?? null;
}

/** Returns the current signed-in Supabase user, or null. */
export async function getSupabaseUser(): Promise<{ id: string; email: string | null } | null> {
  return (await getSupabaseStudioAuth())?.user ?? null;
}
