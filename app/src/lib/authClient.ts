/**
 * Client helper for Google OpenID Connect authentication, user credits, and global pool status.
 * Never reads or stores credentials in localStorage, sessionStorage, or URLs.
 */

export interface AuthUser {
  sub: string;
  email: string;
  name: string;
  picture_url: string | null;
  is_owner: boolean;
}

export interface UserCredits {
  limit_usd: number;
  spent_usd: number;
  reserved_usd: number;
  remaining_usd: number;
}

export interface PoolStatus {
  pool_limit_usd: number;
  spent_usd: number;
  reserved_usd: number;
  remaining_usd: number;
  default_user_credit_usd: number;
  active_global_live_sessions: number;
  max_global_concurrent_live: number;
  max_user_concurrent_live: number;
  live_session_duration_s: number;
  inference_paused?: boolean;
}

export interface AuthState {
  authenticated: boolean;
  google_configured: boolean;
  user: AuthUser | null;
  credits: UserCredits | null;
  pool: PoolStatus | null;
}

function isEphemeralStaticLoopback(): boolean {
  if (typeof window === "undefined") return true;
  const host = window.location.hostname.toLowerCase();
  const port = window.location.port;
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  return isLoopback && port !== "5173" && port !== "8787";
}

export async function fetchAuthState(opts?: { passive?: boolean }): Promise<AuthState> {
  if (opts?.passive && isEphemeralStaticLoopback()) {
    return {
      authenticated: false,
      google_configured: false,
      user: null,
      credits: null,
      pool: null,
    };
  }
  try {
    const res = await fetch("/api/auth/me", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return {
        authenticated: false,
        google_configured: false,
        user: null,
        credits: null,
        pool: null,
      };
    }
    return (await res.json()) as AuthState;
  } catch {
    return {
      authenticated: false,
      google_configured: false,
      user: null,
      credits: null,
      pool: null,
    };
  }
}

export function signInWithGoogleUrl(returnTo?: string): string {
  const dest = returnTo || `${window.location.pathname}${window.location.search}`;
  return `/api/auth/google/start?return_to=${encodeURIComponent(dest)}`;
}

export async function signOut(): Promise<void> {
  await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-KnowRelay-CSRF": "1" },
  }).catch(() => {});
}

export function formatUsd(amount: number | null | undefined): string {
  const n = typeof amount === "number" && Number.isFinite(amount) ? amount : 0;
  return `$${n.toFixed(2)}`;
}
