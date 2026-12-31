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
- Only `.env.example` (placeholder values only) is committed.
- Code checks environment variable availability only and never logs, prints, or serializes secret values.
- CI and local pre-commit checks run `uv run python tools/secret_scan.py`.

## 3. Planned Web & API Security (`WPS-20`, `WPS-22`, `WPS-24`)

When `app/` and `worker/` are introduced in Phase 2+:

- **Security headers on all Worker responses:** Strict `Content-Security-Policy` (zero `unsafe-eval`, zero `*` wildcards, zero `http://`, `img-src 'self' data:` for inline SVG favicon), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security: max-age=31536000`.
- **Hardware permissions (`Permissions-Policy`):** Deny `geolocation`, `payment`, `usb` everywhere; allow `camera=(self), microphone=(self)` **strictly** on justified Act III interactive coaching routes (deny elsewhere).
- **Authenticated & rate-limited inference endpoints:** Every endpoint triggering paid Gemini calls (including Gemini Live session token issuance) requires server-side authentication, same-origin CSRF checks, request size limits, rate limits, `Cache-Control: no-store`, and fails closed when secrets are missing.
- **Independent resources:** Dedicated Cloudflare Worker(s) and bindings; no shared D1/KV/R2 with unrelated Elastic Banana apps.

## 4. Shared Infrastructure Boundary (`WPS-23`)

Zero modifications to CFLab, BananaGate, LabBox, Cloudflare DNS/Registrar, Route 53, or sibling repositories occur without explicit owner authorization.
