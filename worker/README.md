# `worker/` — Cloudflare Worker API (Deferred to Phase 2+)

No Cloudflare Worker is provisioned or deployed during Phase 0.

## Planned Scope

- **Proposed preview:** `https://knowrelay-preview.hmarquardt.workers.dev` (isolated, `noindex`, analytics inert, no production bindings).
- **Proposed production:** `https://knowrelay.elasticbanana.com` (gated via GitHub Actions `CLOUDFLARE_DEPLOY_ENABLED=true` or explicit `workflow_dispatch` on `main`).
- **Security (`WPS-20`, `WPS-22`, `WPS-24`):** Strict CSP and security headers on all responses (limiting `camera`/`microphone` in `Permissions-Policy` strictly to justified Act III live coaching routes), authenticated/rate-limited inference endpoints, dedicated per-app bindings only where justified, `/version.json` commit-SHA endpoint for `WPS-26` smoke verification.
