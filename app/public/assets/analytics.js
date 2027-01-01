/* Self-hosted CFLab Analytics client for KnowRelay (WPS-03, WPS-04).
 * Zero cookies, zero localStorage, honors DNT & GPC, inert on localhost/127.0.0.1/*.workers.dev.
 * Captures only the 5 standard UTM parameters without polluting canonical URLs.
 */
(() => {
  const COLLECT_URL = "https://analytics.aismallbizguru.com/collect";
  const SITE_RE = /^as_[A-Za-z0-9]{8,64}$/;
  const UTM_MAP = [
    ["utm_source", "source"],
    ["utm_medium", "medium"],
    ["utm_campaign", "campaign"],
    ["utm_content", "content"],
    ["utm_term", "term"],
  ];
  const SESSION_KEY = "kr_cflab_sid";
  const SESSION_TS_KEY = "kr_cflab_ts";
  const SESSION_TTL_MS = 30 * 60 * 1000;

  const scriptEl = document.currentScript;
  const siteId = (scriptEl && scriptEl.getAttribute("data-site")) || "";
  if (!SITE_RE.test(siteId)) return;

  const host = (window.location.hostname || "").toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".workers.dev") ||
    host.endsWith(".local")
  ) {
    return;
  }
  if (navigator.doNotTrack === "1" || window.doNotTrack === "1") return;
  if (navigator.globalPrivacyControl === true) return;

  const params = new URLSearchParams(window.location.search || "");
  const utm = {};
  for (const [paramKey, cflabKey] of UTM_MAP) {
    const val = (params.get(paramKey) || "").trim();
    if (val) utm[cflabKey] = val.slice(0, 120);
  }

  let session = "s_ephemeral";
  try {
    const now = Date.now();
    const prevTs = Number(sessionStorage.getItem(SESSION_TS_KEY) || "0");
    let sid = sessionStorage.getItem(SESSION_KEY) || "";
    if (!sid || now - prevTs > SESSION_TTL_MS) {
      sid = "s_" + now.toString(36) + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(SESSION_KEY, sid);
    }
    sessionStorage.setItem(SESSION_TS_KEY, String(now));
    session = sid;
  } catch {
    // Ignore blocked sessionStorage
  }

  let referrer = "";
  try {
    if (document.referrer) {
      const refOrigin = new URL(document.referrer).origin;
      if (refOrigin && refOrigin !== window.location.origin) {
        referrer = refOrigin;
      }
    }
  } catch {
    referrer = "";
  }

  const eventUid = "e_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  const body = {
    site: siteId,
    kind: "pageview",
    name: "pageview",
    path: window.location.pathname || "/",
    session,
    event_uid: eventUid,
    ...(referrer ? { referrer } : {}),
    ...(Object.keys(utm).length > 0 ? { utm } : {}),
  };

  try {
    void fetch(COLLECT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      mode: "cors",
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Analytics never degrades rendering
  }
})();
