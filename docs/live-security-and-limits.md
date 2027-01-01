# Phase 3E — Live Coaching Security, Privacy & Termination Boundaries

## 1. Threat Model & Core Guarantees

- **Zero exposed long-lived keys:** `GEMINI_API_KEY` stays strictly server-side (local `.dev.vars`/`.env` or Worker secret). It is never bundled into `app/dist/`, browser storage, URLs, logs, or analytics.
- **No anonymous public token issuance:** `POST /api/live/sessions` and `POST /api/live/sessions/:id/terminate` require:
  1. Explicit `INFERENCE_ENABLED === "true"` (fails closed `503` by default).
  2. Constant-time Bearer auth check against `KNOWRELAY_OWNER_TOKEN` (`>= 16` chars; `503` if unset, `401` if invalid).
  3. Exact same-origin `Origin` header check (`403` on mismatch/missing).
  4. Custom CSRF header `X-KnowRelay-CSRF: 1` (`403` if missing).
  5. Strict slug/model allowlists (`gemini-live-1`, `gemini-live-duplex-1`), `max_duration_seconds` in `15..300`, concurrency limit (`1` active session), rate limit (`6` sessions/hour), and conservative preflight budget reservation.
- **Ephemeral token hygiene:** Short-lived `auth_token` values are returned with `Cache-Control: no-store` and held **in memory only** — never persisted in `localStorage`, `sessionStorage`, URL query strings, analytics, or diagnostic JSON.

## 2. Empirical Server-Side Termination Finding

During the Phase 3B spike (2026-12-31):

- `POST /v1beta/interactions/{id}/cancel` returned **HTTP `400`** (`"Cancelling this interaction is not supported."`) on **both** `gemini-live-1` and `gemini-live-duplex-1`.
- `DELETE /v1beta/interactions/{id}` returned **HTTP `200 OK`** (`358 ms` on `gemini-live-1`, `311 ms` on `gemini-live-duplex-1`).
- Pairing backend `DELETE` with client `interaction.cancel` closed the active `gemini-live-1` WebSocket with `interaction.cancelled` and code `1000`.

### Honest Limitation (Why Live Coaching Remains Owner-Only)

Token expiry (`expires_at`, ~30 min upstream default) alone does **not** guarantee instant mid-session billing cutoff if a malicious client ignores disconnect signals. Furthermore, Cloudflare Workers isolate memory (`activeSessions`, `isolateSpendUsd`) is per-isolate rather than globally durable without external storage (KV/Durable Object).

Therefore:
- Live coaching **must remain strictly owner-only** in local/preview environments until durable global quota/accounting and upstream revocation guarantees are verified.
- Public read-only browsing (`/`, `/library/`, `/explore/*`, `/methodology/`, `/about/`) remains unaffected and completely anonymous.

## 3. Browser Permissions, Storage & Scoped Headers

- **Default (all non-`/learn/*` routes):**
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
  - `connect-src 'self' https://analytics.aismallbizguru.com`
- **Coaching route (`/learn/*` only):**
  - `Permissions-Policy: camera=(self), microphone=(self), geolocation=(), payment=(), usb=()`
  - `connect-src 'self' https://analytics.aismallbizguru.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com`
  - `media-src 'self' https://upload.wikimedia.org blob:`
- **Explicit learner opt-in:** Camera and microphone tracks are requested **only** when the learner clicks **Start Live Coaching**. Pausing video/muting audio disables tracks immediately; stopping or unloading calls `track.stop()`, `session.cancel()`/`detach()`, and `POST /api/live/sessions/:id/terminate`.
- **No raw media storage:** KnowRelay does not record, upload to KnowRelay servers, or store raw learner audio or video by default.
