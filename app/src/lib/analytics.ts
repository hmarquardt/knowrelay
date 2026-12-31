/**
 * Inert CFLab Analytics client (WPS-03, WPS-04).
 *
 * - Strictly inert unless a valid owner-registered `as_...` Site ID is injected at build time.
 * - Never fires on localhost, 127.0.0.1, *.workers.dev previews, or 404 pages.
 * - Honors Do Not Track (DNT) and Global Privacy Control (GPC).
 * - Cookieless sessionStorage ID with 30-minute inactivity rotation.
 * - Captures only the 5 standard UTM parameters without polluting canonical URLs.
 */

export const CFLAB_COLLECT_URL = "https://analytics.aismallbizguru.com/collect";
const SITE_ID_RE = /^as_[A-Za-z0-9]{8,64}$/;
const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
const SESSION_KEY = "kr_cflab_sid";
const SESSION_TS_KEY = "kr_cflab_ts";
const SESSION_TTL_MS = 30 * 60 * 1000;

export interface UtmFields {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
}

export function extractUtmParams(search: string): UtmFields {
  const params = new URLSearchParams(search);
  const out: UtmFields = {};
  for (const key of UTM_KEYS) {
    const val = params.get(key)?.trim();
    if (val) {
      out[key] = val.slice(0, 120);
    }
  }
  return out;
}

export function shouldSendAnalytics(opts: {
  siteId?: string;
  hostname: string;
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  isErrorPage?: boolean;
}): boolean {
  if (opts.isErrorPage) return false;
  if (!opts.siteId || !SITE_ID_RE.test(opts.siteId)) return false;
  const host = opts.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".workers.dev") ||
    host.endsWith(".local")
  ) {
    return false;
  }
  if (opts.doNotTrack === "1") return false;
  if (opts.globalPrivacyControl === true) return false;
  return true;
}

function getSessionId(): string {
  try {
    const now = Date.now();
    const prevTs = Number(sessionStorage.getItem(SESSION_TS_KEY) || "0");
    let sid = sessionStorage.getItem(SESSION_KEY) || "";
    if (!sid || now - prevTs > SESSION_TTL_MS) {
      sid = `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      sessionStorage.setItem(SESSION_KEY, sid);
    }
    sessionStorage.setItem(SESSION_TS_KEY, String(now));
    return sid;
  } catch {
    return "ephemeral";
  }
}

export function initAnalytics(isErrorPage = false): void {
  const metaEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const siteId = metaEnv?.VITE_CFLAB_SITE_ID || "";
  const win = window as unknown as { doNotTrack?: string };
  const nav = navigator as unknown as { doNotTrack?: string; globalPrivacyControl?: boolean };
  const allowed = shouldSendAnalytics({
    siteId,
    hostname: window.location.hostname,
    doNotTrack: nav.doNotTrack ?? win.doNotTrack ?? null,
    globalPrivacyControl: nav.globalPrivacyControl,
    isErrorPage,
  });
  if (!allowed) return;

  const payload = {
    site: siteId,
    path: window.location.pathname,
    referrer: document.referrer ? new URL(document.referrer).origin : "",
    sid: getSessionId(),
    utm: extractUtmParams(window.location.search),
  };
  try {
    void fetch(CFLAB_COLLECT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      credentials: "omit",
      mode: "cors",
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Silent failure — analytics never blocks rendering.
  }
}
