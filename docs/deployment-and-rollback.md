# Deployment, Verification & Rollback Runbook

## 1. Live Production Environment (`WPS-24`, `WPS-25`)

- **Production URL:** `https://knowrelay.elasticbanana.com/` (no separate preview environment per owner directive)
- **Authoritative source:** GitHub `hmarquardt/knowrelay`, branch `main`
- **Dedicated Cloudflare Worker:** `knowrelay` (`workers_dev: false`, `preview_urls: false`, `run_worker_first: true`)
- **Dedicated R2 bucket:** `knowrelay-media` (private, no public `r2.dev` exposure; streamed through Worker with HTTP `206 Partial Content` byte-range support)
  - `packages/index.json` + 4 published `AppPackageView` JSONs (`pottery-p1-seq`, `enxertia-p1-full-segmented-v2`, `origami-p1-multivideo`, `origami-p3-part1-full`)
  - `media/pottery_02.webm` (daSupremo, CC BY-SA 4.0)
  - `media/enxertia_por_garfagem.webm` (Nevinho, CC BY-SA 3.0)
  - `media/hexagonal_origami_box_part_1.webm` (Slashme, CC BY-SA 3.0 — source-aligned `offset=0` VP9/Opus transcode from `.ogv`)
  - `media/hexagonal_origami_box_part_2.webm` (Slashme, CC BY-SA 3.0 — source-aligned `offset=0` VP9/Opus transcode from `.ogv`)
- **Worker Secrets (stored exclusively in Cloudflare secrets — never in Git):**
  - `GEMINI_API_KEY` — direct Gemini Developer API key for owner-gated Live coaching
  - `KNOWRELAY_OWNER_TOKEN` — owner authorization token (`>= 16` chars, constant-time verified on `POST /api/live/sessions` and `/api/live/sessions/:id/terminate`)
- **Worker Vars (`worker/wrangler.json`):** `PREVIEW_MODE=false`, `INFERENCE_ENABLED=true`, `KNOWRELAY_LIVE_MAX_SPEND_USD=2.00`, `APP_COMMIT_SHA=<exact deployed commit>` (keeps `account_id`, `routes`, and secrets out of committed config).

## 2. CFLab Analytics Registration (`WPS-03`, `WPS-04`, `WPS-23`)

- **Site ID (public tracking ID):** `as_2AOokX2wx8pDf7Y1r06oEI`
- **Database / Slug:** `cflab-analytics` D1, row `id=17`, `slug='knowrelay'`, primary domain `knowrelay.elasticbanana.com`
- **Privacy invariants:** Cookieless, 30-min `sessionStorage` rotation, DNT & GPC honored, 5-key UTM forwarding without polluting canonical URLs, inert on `localhost`/`127.0.0.1`/`*.workers.dev`, omitted from `404.html`.
- **D1 Time Travel bookmarks (2027-01-01 registration):**
  - Before insert: `0000176c-00000000-00005153-8a8599a2201563fdeccf39da963ebc4d`
  - After insert: `0000176c-00000002-00005153-e2a3c81e676f42e11846212db35ad644`

## 3. GitHub Actions Gated Deployment (`WPS-25`)

Workflow: `.github/workflows/validate.yml`
- **`validate` job** runs on every push/PR: schema check, Ruff, pytest, secret scan, `app` `npm ci`/`typecheck`/`build`/`test`, `worker` tests, and `wrangler deploy --dry-run`.
- **`deploy` job** runs only on `main` when `vars.CLOUDFLARE_DEPLOY_ENABLED == 'true'` OR via explicit `workflow_dispatch` with `deploy_production=true`.
- To enable automatic CI deployments, add a **KnowRelay-scoped** `CLOUDFLARE_API_TOKEN` repository secret and `CLOUDFLARE_ACCOUNT_ID` variable in GitHub repo settings, then set `CLOUDFLARE_DEPLOY_ENABLED=true`. Never store rotating local Wrangler OAuth tokens in GitHub Secrets.

## 4. Production Smoke Verification (`WPS-26`)

Run read-only live checks after every deploy:

```sh
uv run --with pillow --with playwright python /Users/hmarquardt/elasticbanana/tools/web_standard_check.py \
  check-live --url https://knowrelay.elasticbanana.com \
  --expected-commit "$DEPLOY_SHA" \
  --analytics-site-id as_2AOokX2wx8pDf7Y1r06oEI \
  --browser
```

Also verify HTTP `206` byte-range video streaming on `/media/*`, public read-only `/api/packages/*`, fail-closed `401`/`403` unauthenticated `POST /api/live/sessions`, and owner-authenticated Live session create + `DELETE` terminate cycle.

## 5. Non-Destructive Rollback Procedure (`WPS-27`)

1. **Worker rollback:** Redeploy the previous validated `main` commit through `.github/workflows/validate.yml` (`workflow_dispatch` with `deploy_production=true`), or run `wrangler rollback` on `knowrelay` so Worker code and static assets roll back atomically without altering DNS.
2. **R2 package rollback:** Re-upload the prior validated `*.view.json` files to `knowrelay-media/packages/` without deleting media objects.
3. **Analytics rollback:** Restore `cflab-analytics` only if ever required using the before-registration bookmark recorded above.
4. **Verification:** Re-run `check-live` confirming `/version.json` matches the rolled-back commit SHA.
