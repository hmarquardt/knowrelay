# Deployment, Verification & Rollback Runbook

## 1. Live Production Environment (`WPS-24`, `WPS-25`)

- **Production URL:** `https://knowrelay.elasticbanana.com/` (no separate preview environment per owner directive)
- **Authoritative source:** GitHub `hmarquardt/knowrelay`, branch `main`
- **Dedicated Cloudflare Worker:** `knowrelay` (`workers_dev: false`, `preview_urls: false`, `run_worker_first: true`)
- **Dedicated R2 bucket:** `knowrelay-media` (private, no public `r2.dev` exposure; streamed through Worker with HTTP `206 Partial Content` byte-range support)
  - `packages/index.json` + 4 published `AppPackageView` JSONs (`pottery-p1-seq`, `enxertia-p1-full-segmented-v2`, `origami-p1-multivideo`, `origami-p3-part1-full`)
  - Published `packages/{id}.package.json` artifacts plus full-transcript artifacts (`packages/{id}.transcript.json`) and embedded `transcript` objects in published views for backfilled and newly ingested packages
  - `media/pottery_02.webm` (daSupremo, CC BY-SA 4.0)
  - `media/enxertia_por_garfagem.webm` (Nevinho, CC BY-SA 3.0)
  - `media/hexagonal_origami_box_part_1.webm` (Slashme, CC BY-SA 3.0 — source-aligned `offset=0` VP9/Opus transcode from `.ogv`)
  - `media/hexagonal_origami_box_part_2.webm` (Slashme, CC BY-SA 3.0 — source-aligned `offset=0` VP9/Opus transcode from `.ogv`)
  - `user-media/{owner}/{media_id}.{ext}`, `user-packages/{owner}/{id}.{package,view,transcript}.json`, and `drafts/{job_id}/...` for signed-in uploads and private libraries
  - Versioned FFmpeg WASM runtime and source archive under `/video-tools/ffmpeg/0.12.10/`
- **D1 database:** Existing `knowrelay-db`, bound as `DB`. Its database ID comes from `KNOWRELAY_D1_DATABASE_ID` in the deploy environment or the operator's private `~/.config/secrets/knowrelay.env`.
- **Worker secrets:** Existing `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GEMINI_API_KEY`, `KNOWRELAY_OWNER_EMAIL`, and `KNOWRELAY_OWNER_TOKEN` are managed in Cloudflare. The optional `SESSION_SIGNING_SECRET` takes precedence over the owner token for signing sessions.
- **Worker configuration:** `worker/wrangler.json` contains shared settings, the existing R2 binding, and inference limits. The release command adds the D1 binding, custom domain, and exact commit SHA to a temporary config inside `worker/.wrangler/`.

## 2. CFLab Analytics Registration (`WPS-03`, `WPS-04`, `WPS-23`)

- **Site ID (public tracking ID):** `as_2AOokX2wx8pDf7Y1r06oEI`
- **Database / Slug:** `cflab-analytics` D1, row `id=17`, `slug='knowrelay'`, primary domain `knowrelay.elasticbanana.com`
- **Privacy invariants:** Cookieless, 30-min `sessionStorage` rotation, DNT & GPC honored, 5-key UTM forwarding without polluting canonical URLs, inert on `localhost`/`127.0.0.1`/`*.workers.dev`, omitted from `404.html`.
- **D1 Time Travel bookmarks (2027-01-01 registration):**
  - Before insert: `0000176c-00000000-00005153-8a8599a2201563fdeccf39da963ebc4d`
  - After insert: `0000176c-00000002-00005153-e2a3c81e676f42e11846212db35ad644`

## 3. GitHub Actions and authorized recovery (`WPS-25`)

The [Validate and deploy workflow](../.github/workflows/validate.yml) runs the Python, schema, secret scan, TypeScript, app, and Worker checks. It also dry-runs the same Wrangler configuration the production command generates, using a placeholder database ID.

CI deploys the current `main` commit after validation when explicitly dispatched with `deploy_production=true` or when the push gate is enabled. It requires the `CLOUDFLARE_API_TOKEN` and `KNOWRELAY_D1_DATABASE_ID` repository secrets plus the `CLOUDFLARE_ACCOUNT_ID` repository variable or secret. Leave `CLOUDFLARE_DEPLOY_ENABLED` false until these are configured and a manual dispatch has succeeded. Use a KnowRelay-scoped token with Worker deployment and preflight permissions.

During an owner-authorized production incident, use an existing authenticated Wrangler session and a clean checkout of the intended commit already pushed to `origin/main`:

```sh
node tools/deploy_production.mjs --deploy --break-glass "$(git rev-parse HEAD)"
```

The command checks the database identity against Cloudflare and checks Worker secret names. It then builds, deploys the Worker and assets together, and checks the live commit and runtime. The temporary Wrangler config is removed after use. The command preserves existing Worker secrets and disables automatic resource provisioning.

## Browser video runtime

`@ffmpeg/core` is pinned to version 0.12.10. Its single-threaded WASM file is 32,232,419 bytes, above the 25 MiB Worker Static Assets per-file limit. The existing private `knowrelay-media` R2 bucket stores the versioned JavaScript, WebAssembly and source archives. Only the three fixed first-party runtime URLs are exposed. The optimizer Worker has its own narrowly scoped WebAssembly CSP permission. The site uses the existing cross-origin policy.

When introducing or changing the versioned runtime, stage the binary and matching source before deploying:

```sh
npm --prefix app ci --ignore-scripts
uv run python tools/archive_ffmpeg_sources.py
node tools/stage_video_runtime.mjs --remote
```

The served FFmpeg and x264 build uses GPL-2.0-or-later. The source archive carries the FFmpeg license, build recipe, wrapper and dependency snapshots. This distribution is separate from KnowRelay's software-license decision. Open-source license terms and patent rights for H.264/AAC are separate considerations. The JavaScript SHA-256 implementation uses its upstream MIT license.

The default upload cap is 1 GiB and the duration cap is five minutes. You can lower the byte limit via the Worker variable `KNOWRELAY_MAX_UPLOAD_BYTES`. Apply the additive `0003_media_transfers.sql` migration before the first release with multipart uploads. R2 automatically expires incomplete multipart sessions. Transfer records are cleared on completion or draft cancellation.

## Backfill transcripts for existing packages

Existing signed-in/private packages can be backfilled with the canonical transcription and translation prompts using the fail-closed local tool. It never alters procedural knowledge or evidence; it only adds the `transcript` artifact and language availability.

```sh
# Dry-run with no paid calls
node tools/backfill_transcripts.ts --dry-run \
  --authorize-spend-usd 1.20 --max-requests 10 --media-dir /path/to/media

# Paid run after explicit owner authorization
node tools/backfill_transcripts.ts \
  --authorize-spend-usd 1.20 --max-requests 10 --media-dir /path/to/media
```

The tool updates matching local view/package files under `reports/local/` and writes a separate `{package_id}.transcript.json` artifact. Publish updated artifacts to R2 with Wrangler (`wrangler r2 object put ... --remote`) after validating the updated JSON against the Python schemas. Local backfill spend is recorded in git-ignored `reports/local/transcript-backfill-ledger.json`; production ingestion/upload spend is recorded in D1.

## D1 reservation hygiene

Before release, inspect D1 for active reservations or mismatched reserved balances:

```sh
wrangler d1 execute knowrelay-db --remote --command \
  "SELECT reservation_id, google_sub, status, reserved_micros, actual_micros, note FROM reservations WHERE status='active';"
wrangler d1 execute knowrelay-db --remote --command \
  "SELECT google_sub, spent_micros, reserved_micros FROM users WHERE reserved_micros != 0;"
wrangler d1 execute knowrelay-db --remote --command \
  "SELECT pool_limit_micros, spent_micros, reserved_micros FROM budget_pool WHERE id=1;"
```

Expired Live reservations should be reaped by the cron trigger. If a failed paid operation was settled conservatively without an actual provider call, correct the ledger entry, user/pool spent balances, and reservation status together (and verify totals afterward) so credits are not stranded.

## 4. Runtime verification (`WPS-26`)

The deployment command retries the full runtime check during propagation. It exits nonzero if health, D1 budget-pool reads, the published translation cache, administrator route protection, FFmpeg runtime assets, or R2 range reads still fail. Re-run it in verification mode without deploying:

```sh
node tools/deploy_production.mjs --verify "$(git rev-parse HEAD)"
```

For browser and site-standard checks, use the canonical Elastic Banana verifier:

```sh
uv run --with pillow --with playwright python /Users/hmarquardt/elasticbanana/tools/web_standard_check.py \
  check-live --url https://knowrelay.elasticbanana.com \
  --expected-commit "$(git rev-parse HEAD)" \
  --analytics-site-id as_2AOokX2wx8pDf7Y1r06oEI --browser
```

Use a real administrator browser session to confirm Google sign-in, the dashboard, and balances. The release verifier makes no paid inference calls.

## 5. D1 migrations and rollback (`WPS-27`)

Before a schema change, confirm the current schema and captured D1 Time Travel bookmark for `knowrelay-db`. Review pending migrations and apply only required additive changes to that same database. The deploy command leaves migration execution to the operator.

For a Worker regression, activate a previously verified, D1-bound Cloudflare Worker version with Wrangler rollback, or revert the release on `main` and deploy the resulting commit through the same gated command. Verify the restored SHA and live health. Worker rollback preserves D1 and R2; restore a prior package object separately only if its contents changed.
