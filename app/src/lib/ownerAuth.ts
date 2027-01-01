/**
 * Owner browser-session auth helpers (HttpOnly SameSite=Strict cookie on /api).
 * Raw KnowRelay access codes are never stored in localStorage, sessionStorage, or URLs.
 */

export interface OwnerSessionStatus {
  authenticated: boolean;
  configured: boolean;
  expiresAt: string | null;
}

export async function checkOwnerSession(): Promise<OwnerSessionStatus> {
  try {
    const res = await fetch("/api/auth/session", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      return { authenticated: false, configured: false, expiresAt: null };
    }
    const data = (await res.json()) as {
      authenticated?: boolean;
      configured?: boolean;
      expires_at?: string | null;
    };
    return {
      authenticated: Boolean(data.authenticated),
      configured: Boolean(data.configured),
      expiresAt: data.expires_at ?? null,
    };
  } catch {
    return { authenticated: false, configured: false, expiresAt: null };
  }
}

export async function unlockOwnerSession(
  accessCode: string,
): Promise<{ ok: true; expiresAt: string | null } | { ok: false; message: string }> {
  try {
    const res = await fetch("/api/auth/session", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-KnowRelay-CSRF": "1",
      },
      body: JSON.stringify({ access_code: accessCode.trim() }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      expires_at?: string | null;
      message?: string;
      error?: string;
    };
    if (!res.ok) {
      return {
        ok: false,
        message: data.message || data.error || `Access denied (HTTP ${res.status}).`,
      };
    }
    return { ok: true, expiresAt: data.expires_at ?? null };
  } catch {
    return { ok: false, message: "Network error verifying your KnowRelay access code." };
  }
}

export async function lockOwnerSession(): Promise<void> {
  await fetch("/api/auth/session", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "X-KnowRelay-CSRF": "1" },
  }).catch(() => {});
}
