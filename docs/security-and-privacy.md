# Security, Privacy & Repository Boundaries

## 1. Public Repository Hygiene

`hmarquardt/knowrelay` is currently **public**. The following must **never** enter Git history or future `dist/` builds:

- API keys, tokens, private keys, `.env`, `.dev.vars`, service-account JSONs
- Private research notes or raw conversation transcripts
- Private Elastic Banana configuration (`publishing-registry.json`, `release-checklist.json`, `SKILL.md`)
- Cloudflare account IDs or private email destinations
- Local media binaries (`media/raw/`, `media/derivatives/`, `*.webm`, `*.ogv`, `*.mp4`, etc.)
- Local spending ledgers and raw inference dumps (`reports/local/`)

## 2. Credential Management (`WPS-21`)

- Local credentials live exclusively in git-ignored `.env` / `.dev.vars` or `~/.config/secrets/*.env` (mode `0600`).
- Production Worker secrets stay server-side: `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `KNOWRELAY_OWNER_EMAIL`, `KNOWRELAY_OWNER_TOKEN`, and optional `SESSION_SIGNING_SECRET`.
- Only `.env.example` (placeholder values only) is committed.
- Code checks environment-variable availability only and never logs, prints, or serializes secret values.
- CI and local pre-commit checks run `uv run python tools/secret_scan.py`.
- Browser clients never receive long-lived Gemini API keys. Live coaching receives only short-lived, interaction-scoped credentials.

## 3. Implemented Production Security

- **Security headers on Worker responses:** Strict `Content-Security-Policy` (no third-party script injection; route-scoped WebAssembly permission only for the local FFmpeg worker), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`.
- **Hardware permissions (`Permissions-Policy`):** `geolocation`, `payment`, and `usb` are denied everywhere; `camera=(self), microphone=(self)` is allowed only on the Practice/Learn route. Other routes, including Create, deny camera/microphone access.
- **Authentication & CSRF:** Google OpenID Connect uses Authorization Code + PKCE `S256`, state/nonce checks, and RS256 ID-token verification with only `openid email profile` scopes. Signed HttpOnly session cookies identify accounts by stable Google `sub`. State-changing API routes require same-origin `Origin` validation plus `X-KnowRelay-CSRF: 1`; read-only routes are explicitly scoped. Gemini processing status polling is `POST` because it persists job state.
- **Owner/admin controls:** `/api/admin/*` and owner-only translation/backfill operations require either the owner bearer token or a configured owner/admin Google session. Inference can be paused globally.
- **Private data isolation:** Uploaded media and personal packages are private to the owning account by default. Other users and anonymous visitors receive 404 for private drafts, media, and packages unless the owner explicitly publishes.
- **Upload integrity:** Uploaded media is size/duration checked, hashed with SHA-256, stored in R2 with bounded multipart parts and checksums, and verified before extraction. Incomplete transfers and temporary Gemini Files API objects are cleaned up or expired.
- **Budget fail-closed behavior:** Every paid Gemini endpoint and offline paid tool requires explicit authorization/ceiling checks before calling the provider; paid endpoints reserve against personal and shared D1 budgets and settle actual usage afterward.

## 4. Privacy Boundaries

- Uploaded video is sent to the Gemini Developer API (Files API) for processing and deleted after extraction/transcription finishes or fails.
- Local FFmpeg preparation runs entirely in the browser worker; the browser uploads only the accepted rendition.
- Learner camera/microphone frames are requested only after explicit opt-in on the Practice route and are not stored by KnowRelay.
- Cookieless CFLab Analytics honors Do Not Track and Global Privacy Control, captures only aggregate page views and standard UTM keys, and stays inert on localhost, preview hosts, and 404 pages.
- Full transcripts, evidence translations, and procedural packages remain labeled *preliminary, unreviewed* until human review.

## 5. Shared Infrastructure Boundary (`WPS-23`)

Zero modifications to CFLab, BananaGate, LabBox, Cloudflare DNS/Registrar, Route 53, or sibling repositories occur without explicit owner authorization.
