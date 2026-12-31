# Phase 2 Completion Report — Evidence Explorer Studio

**Date:** 2026-12-31  
**Project:** KnowRelay (*Human knowledge. Passed forward.*)  
**Branch:** `phase2/evidence-explorer-studio` (branched from merged `main` at `110d6d738503319fbf272723f4be2fd491fb8e49`)  
**Status:** Local implementation & verification complete — awaiting owner review before merge, push, or provisioning.  
**Phase 2 Paid Inference Spend:** **$0.00 USD** (zero Gemini API calls executed).

---

## 1. Phase 1 Merged Commit & Remote Verification

- **Phase 1 merged commit on `main`:** `110d6d738503319fbf272723f4be2fd491fb8e49`
- **Remote synchronization:** Verified local `main == origin/main` after fast-forward merge and push.
- **GitHub Actions validation (`Validate`):** Passed on `main` (prior to branching Phase 2).
- **Phase 2 branch:** `phase2/evidence-explorer-studio` (local only — **not** merged or pushed).

---

## 2. Preflight Data-Quality Corrections (Zero-Cost Re-Assembly)

- **BCP-47 `pt-BR` vs `pt` assembly fix:** Updated `packages/knowrelay_core/models.py` (`AssemblyMetadata.detected_source_languages`), `packages/knowrelay_core/assembly.py` (`canonical_source_language` safe bare-subtag normalization; distinct regional tags such as `pt-PT` vs `pt-BR` are never collapsed and instead emit a `ConflictingObservation`), `tools/run_segmented_pipeline.py` (`--canonical-source-language`), and `tests/test_segmentation_and_assembly.py` (`test_assembly_language_normalization_and_regional_conflict`).
- **Cached re-assembly (`$0.00`):** Generated `reports/local/phase2/graft_full_seg_v2.package.json` from cached Phase 1 windows:
  - `available_languages`: `["pt-BR", "en"]`
  - `source_language`: `"pt-BR"`
  - `detected_source_languages`: `["pt-BR", "pt"]`
  - `translation_field_coverage`: **`1.0`** (fixed from `0.5` in Phase 1)
  - `events_matched`: `6 / 7`, `median_abs_start_error_ms`: `2000.0` (methodology unchanged — genuine assembly fix, not an evaluator change).
- **Origami coverage audit:** Recorded in `docs/origami-coverage-audit.md`.
- **Media hosting investigation:** Recorded in `docs/media-hosting-investigation.md`.
- **Publication candidates manifest:** Recorded in `media/manifests/publication-candidates.manifest.json` (`publication_status: "proposed_unapproved"`).

---

## 3. Implemented Routes

| Route | Purpose |
| --- | --- |
| `/` | Mission-first homepage explaining why expertise is fragile, introducing the three acts and four plain-language epistemic labels. |
| `/library/` | Package catalog with origin filtering (`Local Phase 1 Extraction` vs `Synthetic Preview Fixture`), language/epistemic counts, and honest static fallback. |
| `/explore/` & `/explore/<package-id>/` | **Evidence Explorer Studio** — sticky multi-video `<video controls>` player with HTTP 206 byte-range seeking, source switcher, approximate-window notice, creator/license line, unavailable-media fallback, language switcher preserving selected state, and five inspector tabs (`Procedure`, `Claims`, `Evidence`, `Glossary`, `Uncertainty`). |
| `/learn/` & `/learn/<package-id>/` | **Deterministic Practice Mode** (defaults to `origami-p1-multivideo`) — materials checklist, progress bar (`<progress>`), self-confirmed step completion, backtracking, retry/recovery guidance, synced Part 1 / Part 2 clip navigation, `localStorage` persistence, Part 1 missing-coverage notice, explicit "no camera / no Gemini Live coaching" banner, and inert `CoachingObserverAdapter`. |
| `/methodology/` | Plain-language pipeline overview, epistemic label table, and current limitations. |
| `/about/` | Source media credits, CC BY-SA 3.0/4.0 licenses, ethics/consent boundaries, privacy posture, and deferred software license notice. |
| `/404.html` | Accessible error route with `noindex, nofollow` and no canonical link. |

All routes share a documentary palette (deep forest-teal `#15403d`, charcoal ink `#112625`, parchment `#f6f2e9`, ivory `#fbf9f4`, accessible copper `#9a4718`, brass `#e2a15b` on dark surfaces), system serif/sans/mono stacks (zero external font CDNs), percent-encoded inline SVG favicon, and zero inline `<script>` or `style="..."` attributes (`script-src 'self'; style-src 'self'`).

---

## 4. Visual Review Summary (Desktop & Mobile Screenshots)

Captured locally into git-ignored `reports/local/phase2/screenshots/` and visually inspected:

- **Desktop (`1440×900`):** `home-desktop.png`, `explore-grafting-desktop.png`, `explore-pottery-desktop.png`, `learn-origami-desktop.png`
- **Mobile (`390×844`):** `home-mobile.png`, `explore-grafting-mobile.png`, `explore-pottery-mobile.png`, `learn-origami-mobile.png`
- **Social preview card:** `app/public/og-knowrelay.png` (1200×630 PNG, 55,019 bytes) — fixed initial right-edge clipping of `knowrelay.elasticbanana.com` and visually re-verified clean alignment.
- **Responsive defect caught and fixed:** First Playwright mobile run found `scrollWidth=657 > innerWidth=390` on `/explore/enxertia-p1-full-segmented-v2/` caused by wide `<select>` option labels and unconstrained grid tracks. Fixed with `minmax(0, 1fr)` grids, `min-width: 0` / responsive width on `.control-group` and `select`, and `overflow-wrap: anywhere` on cards; re-verified `0px` overflow across all tested desktop and mobile routes.
- **Live video playback verified:** Real frames rendered in Chromium for Pottery (`0:00 / 8:31`), Grafting (seeked to `00:34`), and Origami Part 1 (`0:32 / 2:15` & `0:45 / 2:15`).

---

## 5. Data & Media Handling Architecture

Three strictly separated tiers prevent unreviewed third-party media or private inference artifacts from leaking into public Git or `app/dist/`:

1. **Synthetic development fixtures** (`app/src/data/syntheticCatalog.ts`, committed): used solely as a static fallback when local `/api/packages` is unavailable.
2. **Real local Phase 1/2 evaluation packages** (git-ignored `reports/local/phase2/studio-views/`): served only by Vite dev-only middleware (`app/localDevPlugin.ts`) along with HTTP 206 byte-range local media streaming (`/local-media/*`). Never bundled into `app/dist/`.
3. **Publication candidate manifest** (`media/manifests/publication-candidates.manifest.json`): records attribution, license versions, transform history, and `proposed_unapproved` status pending owner rights review.

**Worker API (`worker/`):** Implements `/api/health`, `/version.json`, `/api/packages`, `/api/packages/:id`, `/api/manifests`, strict slug validation (`400`/`404`), fail-closed `/api/inference` (`503`), strict CSP/security headers on every response, and preview-mode `X-Robots-Tag: noindex, nofollow`. Zero database bindings; zero Gemini credentials exposed to the browser.

**Live Wikimedia Commons hosting findings** (`docs/media-hosting-investigation.md`, verified 2026-12-31):
- `HEAD` with `Range` returns `HTTP/2 416`, whereas `GET` with `Range: bytes=0-1023` returns `HTTP/2 206 Partial Content`, `Accept-Ranges: bytes`, and `Access-Control-Allow-Origin: *`.
- `Enxertia_por_garfagem.webm` is served with `Content-Type: audio/webm`.
- `Hexagonal_origami_box_part_1.ogv` and `part_2.ogv` contain unmarked keyframes unsuitable for direct browser hotlinking; local Chromium-playable source-aligned `.webm` previews (`offset=0`) were generated in git-ignored `media/derivatives/` for Phase 2 local testing. No Cloudflare R2 bucket has been provisioned.

---

## 6. Browser & Automated Test Results

- **Playwright E2E (`tests/e2e_studio.py` against live Vite dev server `127.0.0.1:4173`):** **17/17 checks passed**:
  - `dev_server_health_ok`, `home_render_and_screenshot_desktop`, `keyboard_navigation_home_to_library`
  - `library_lists_all_three_phase1_packages` (`pottery-p1-seq`, `enxertia-p1-full-segmented-v2`, `origami-p1-multivideo`)
  - `methodology_about_404_ok`
  - `grafting_video_seek_ok(34.0s~34s)`, `grafting_lang_switch_preserves_state`, `grafting_claims_epistemic_labels_ok`, `grafting_glossary_ok`, `grafting_uncertainty_and_conflicts_ok`
  - `pottery_und_honest_mode_ok` (visual observation mode, zero fabricated spoken excerpts)
  - `origami_multivideo_switch_and_seek_ok(0.0s~0s)`
  - `origami_practice_persistence_retry_backtrack_ok` (`localStorage` reload check + recovery guidance + Previous step)
  - `desktop_zero_console_page_external_errors` (0 console errors, 0 page errors, 0 external requests)
  - `invalid_and_missing_package_states_ok` (`400`/`404` states)
  - `unavailable_media_fallback_ok` (aborted `/local-media/*` displays fallback without breaking inspector)
  - `mobile_390_no_overflow_zero_errors` (0px overflow, 0 console/page errors)
- **Frontend unit tests (`node --test app/test/analytics.test.mjs`):** 2/2 passed.
- **Worker unit tests (`node --test worker/test/worker.test.mjs`):** 5/5 passed.
- **Python suite, Ruff, Schema check, Secret scan:** Run and verified in the final Phase 2 commit checkpoint (see completion message for exact counts).

---

## 7. Elastic Banana Web Project Standard (WPS) Status

- Ran `/Users/hmarquardt/elasticbanana/tools/web_standard_check.py check-build --dist app/dist --origin https://knowrelay.elasticbanana.com --no-require-analytics --browser`:
  - **Result:** `[PASS] web_standard_check (check-build): 0 error(s), 0 warning(s)`
- Initial issues resolved: percent-encoded spaces (`%20`) in inline SVG favicon URI (`WPS-01`), semantic skip-link/`<main id="main">`/single `<h1>` in static HTML shells (`WPS-13`/`WPS-14`), `--brass` `:focus-visible` ring contrast on dark hero/header/footer (`WPS-15`), and removal of all inline `style="..."` attributes in `learn.ts` in favor of `.mt-*` classes and native `<progress>`.
- **CFLab Analytics:** Inert integration (`app/src/lib/analytics.ts`) honors DNT, GPC, `localhost`/`127.0.0.1`/`*.workers.dev`/404 exclusions, and 30-min cookieless `sessionStorage` rotation. Requires an owner-registered `as_...` `VITE_CFLAB_SITE_ID`; no Site ID was registered or fabricated.

---

## 8. Remaining Data-Quality Gaps

- **All packages remain `preliminary_unverified`:** Zero packages have undergone independent bilingual or domain-expert review.
- **Origami Part 1 coverage gap (`docs/origami-coverage-audit.md`):** Only `00:30–02:05` of Part 1 (and `00:00–00:55` of Part 2) was extracted in Phase 1. Windows `00:00–00:30` and `02:05–11:55` (14 overlapping windows) remain unextracted. Estimated conservative cost for completing Part 1: worst-case `~$2.11` (expected `~$0.90–$1.25`). **Recommended separate budget authorization: `$2.50 USD`.**
- **Pottery (`pottery-p1-seq`):** 0 spoken excerpts recorded (`und`), 3 open questions, 1 conflict, 2 ergonomic safety inferences. Requires human/cultural expert consultation if spoken context or Ghanaian regional craft terminology is desired.
- **Grafting (`enxertia-p1-full-segmented-v2`):** 5 open questions, 6 unresolved cross-window conflicts preserved honestly for review; bilingual Portuguese-English accuracy has not been independently audited.

---

## 9. Licensing & Publication-Readiness Status

- **Repository visibility:** Remains `PUBLIC`. No raw video binaries, local derivatives, local extraction packages, `.env`, or `reports/local/` files are committed or bundled in `app/dist/`.
- **Source licenses preserved:** Act I (`CC BY-SA 4.0`, daSupremo), Act II (`CC BY-SA 3.0`, Nevinho), Act III (`CC BY-SA 3.0`, Slashme).
- **ShareAlike & hosting review:** Before public R2 hosting or redistribution of transcoded Origami `.webm` files, confirm ShareAlike attribution requirements and license notices (`media/manifests/publication-candidates.manifest.json`).
- **Software license:** Still **unset / deferred** pending competition eligibility confirmation.

---

## 10. Actual Inference Usage & Costs

| Phase | Requests (OK / Reserve) | Conservative Est. (Jan 1 rate) | Active Rate Est. (Dec 31) | Budget Cap |
| --- | --- | --- | --- | --- |
| Phase 0 | 3 / 0 | `$0.450420` | `$0.225210` | `$2.00` |
| Phase 1 | 11 / 2 (HTTP 400 reserves) | `$1.132736` | `$0.417284` | `$5.00` |
| **Phase 2** | **0 / 0** | **`$0.000000`** | **`$0.000000`** | **`$0.00` (no auth requested)** |
| **Cumulative** | **14 / 2** | **`$1.583156`** | **`$0.642494`** | — |

USD invoices must be confirmed from Google AI Studio / Cloud Billing console; ledgers in `reports/local/` remain untouched.

---

## 11. Recommended Phase 3 — Gemini Live Coaching Architecture

1. Implement the already-typed `CoachingObserverAdapter` (`app/src/types/contract.ts`) with a `gemini_live` driver behind explicit user opt-in camera/microphone permission prompts.
2. Add an authenticated, rate-limited Worker endpoint (replacing the Phase 2 `503` stub) that mints short-lived session tokens server-side using a fail-closed spending guard — never exposing `GEMINI_API_KEY` to the browser.
3. Ground live coaching prompts strictly in the selected package's verified `procedure_outline`, completion cues, and `recovery_target_action_ids` — keeping unresolved uncertainties visible and avoiding invented steps.
4. Before Act III live coaching demo, authorize completion of the missing Part 1 hexagonal ring windows (`$2.50` suggested cap) so the target procedure is contiguous and complete.
5. Update `Permissions-Policy` (`camera=(self), microphone=(self)`) only on the live coaching route when enabled.

---

## 12. Outstanding Owner Decisions

1. **Merge & preview:** Approve merging `phase2/evidence-explorer-studio` into `main` (and pushing).
2. **Origami Part 1 completion budget:** Decide whether to authorize `$2.50 USD` to extract the remaining 14 Part 1 windows before Phase 3 live coaching.
3. **Media hosting strategy:** Approve dedicated Cloudflare R2 hosting (and ShareAlike attribution review) for transcoded Origami `.webm` and reliable byte-range video delivery.
4. **Software license:** Select final repository license once hackathon rules are confirmed.
5. **Provisioning & analytics:** Authorize Cloudflare Worker/preview provisioning, DNS, and CFLab Analytics Site ID registration when ready for public preview/production.
