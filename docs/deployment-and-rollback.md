# Deployment, Verification & Rollback Plan

> **Phase 0 status:** No Cloudflare resources, DNS records, preview Workers, or CFLab Analytics Sites have been provisioned or modified.

## 1. Planned Environments (`WPS-24`, `WPS-25`)

- **Authoritative source:** GitHub `hmarquardt/knowrelay`, branch `main`.
- **Preview (isolated):** `https://knowrelay-preview.hmarquardt.workers.dev`
  - Dedicated preview Worker (`knowrelay-preview`)
  - No production bindings, no production domains
  - Enforces `<meta name="robots" content="noindex, nofollow">` and `X-Robots-Tag: noindex, nofollow`
  - CFLab Analytics strictly inert (`WPS-03`)
- **Production (proposed):** `https://knowrelay.elasticbanana.com`
  - Dedicated production Worker
  - Strictly gated via GitHub Actions: `validate` job must pass on every push/PR, and deploy requires either owner-enabled `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` (default `false`) or explicit `workflow_dispatch` on `main` with `deploy_production=true`.
  - Redacted token preflight (prints HTTP status only, never credentials or account IDs).
  - Never deploy uncommitted local changes; local `wrangler deploy` is break-glass only.

## 2. Planned CFLab Analytics Registration (`WPS-03`, `WPS-04`, `WPS-23`)

Deferred until Phase 6 with explicit owner authorization:
1. List existing Sites in CFLab Analytics first (never duplicate Sites).
2. Register `knowrelay.elasticbanana.com` (and alias if needed) to obtain its public `as_...` Site ID.
3. Integrate cookieless CFLab collector with DNT + GPC opt-out and 5-key UTM forwarding without polluting canonical URLs.

## 3. Post-Deploy Smoke Verification (`WPS-26`)

Every preview and production release must run read-only live verification (`tools/web_standard_check.py check-live --url <origin> --expected-commit <sha> --browser`):
- Exact deployed Git commit SHA matches `/version.json`
- HTTP `200` on primary routes and HTTP `404` on an unknown route (`noindex`, zero analytics)
- Inline SVG favicon valid on all HTML pages including `404`
- Live `1200×630` social card returns HTTP `200` + `image/png`
- Full OG, X Card, canonical, `/robots.txt`, `/sitemap.xml`, and security headers pass
- Zero draft/private/source leakage in live responses

## 4. Non-Destructive Rollback Procedure (`WPS-27`)

1. **Application rollback:** Redeploy the previous validated commit on `main` via the same gated CI workflow, or promote the prior Cloudflare Worker version so code and static assets roll back atomically without altering DNS.
2. **Data rollback (if D1 is later added):** Record a D1 Time Travel bookmark before any remote schema migration; fail closed on non-additive migrations without explicit owner approval.
3. **Post-rollback verification:** Re-run `check-live` against the rolled-back commit SHA to confirm recovery.
