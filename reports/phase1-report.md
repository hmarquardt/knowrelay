# KnowRelay — Phase 1 Completion Receipt

- **Date:** 2026-12-31
- **Branch:** `phase1/generalized-engine` (branched from `main` @ `55b46cd38487169aeee42ceb721178a4902d8065`; **local commit only — not merged into `main`, not pushed**)
- **Status:** **Phase 1 Complete — All Three Domains Extracted, Assembled, Schema-Validated (`v1.1.0`), and Evaluated (`preliminary_unverified`)**
- **Phase 1 Authorized Ceiling:** **`$5.00 USD`** (separate ledger `reports/local/phase1/budget-ledger.json`; Phase 0 ledger untouched)

---

## 1. Branch & Commit Baseline

- **Base commit (`main`):** `55b46cd38487169aeee42ceb721178a4902d8065`
- **Working branch:** `phase1/generalized-engine`
- **Unchanged boundaries:** `main` untouched, no push to `origin`, public repo visibility maintained, license selection deferred, zero Cloudflare/DNS/CFLab Analytics/production deployment/social actions.
- **Excluded private artifacts (git-ignored):** `.env`, `media/raw/`, `media/derivatives/`, `reports/local/` (Phase 0 & Phase 1 ledgers, extraction cache, raw wire JSON, compiled packages, audits, eval JSONs).

## 2. Architecture & Schema Changes (`v1.0.0` → `v1.1.0`)

See [ADR 0002](../docs/adr/0002-phase1-schema-and-engine.md):
- **Strict elapsed-time parser (Phase 1A):** `packages/knowrelay_core/timestamps.py` accepts strict `MM:SS[.f..fff]` / `HH:MM:SS[.f..fff]`, rejects bare integers (`"304000"`), negative/reversed ranges, seconds `>= 60`, missing leading zeroes, and out-of-window timestamps without guessing. Invalid evidence is **quarantined** (never silently clamped). Raw clock strings in prose are replaced with `[ev_id]` markers.
- **Segmentation & deterministic assembly (Phase 1B):** `segmentation.py` (55s windows, 10s overlap, tail merge `< 15s`, deterministic clip IDs, safe even-aligned union pillarbox crop) + `assembly.py` (multi-window & multi-video ID namespacing, overlap dedup, terminology merge, cross-window sequential deps, >20s gap uncertainties, **explicit `ConflictingObservation` preservation**).
- **Domain-independent prompt (Phase 1C):** `prompts.py` (`phase1-general-v1`) removes all grafting assumptions; supports `source_language="auto"` / `"und"`, silent/ambient audio, multi-speaker `speaker_label`, `excerpt_type` (`verbatim_quotation` | `reconstructed_summary` | `none`), and optional runtime `domain_context`.
- **Schema `v1.1.0` & claim-level epistemic integrity (Phase 1D):** Backwards compatible with Phase 0 `v1.0.0`. Adds `AtomicClaim`, `SafetyNote`, `RecoveryTransition` (non-linear retry/fallback edges separate from acyclic forward DAG), `ConflictingObservation`, `QuarantinedEvidenceRecord`, and `AssemblyMetadata`. Compact wire DTO (`wire.py`) fits Gemini's constrained-decoding FSM limit.
- **Separated Phase 1E evaluation metrics:** Renames and separates structural evidence-reference coverage (`!= zero hallucinations`), translation field coverage (`!= verified translation accuracy`), unsupported factual assertions, epistemic classification counts (`epistemic_accuracy_verified: false`), and 1-to-1 greedy event matching with `max_width = 35000 ms` guard.
- **Portable app contract (Phase 1H):** `app_contract.py` (`AppPackageView`), `schemas/app-contract.v1.schema.json`, `packages/knowrelay_types/contract.d.ts`, and synthetic examples in `schemas/examples/`.
- **Cache & separate ledgers (Phase 1G):** `cache.py` (SHA-256 keyed local cache); Phase 0 ledger untouched; HTTP `400` rejections logged at `$0.00` without retries.

## 3. Timestamp Regression Test Results

`tests/test_timestamps.py` covers `00:00`, `00:59`, `01:00`, `03:04` (`184000 ms`), `03:17` (`197000 ms`), `03:56` (`236000 ms`), fractional seconds (`00:09.5`, `01:02.25`, `03:04.125`), `HH:MM:SS`, `100:00`, rejection of bare integers (`304000`, `184`), negatives, `01:60`, `00:99`, `01:65:00`, single-digit seconds (`01:5`), reversed ranges, out-of-clip and out-of-source rejection without clamping, clip-offset mapping, and prose timestamp replacement. **Result: 100% passing (included in 60/60 pytest).**

## 4. Segmentation, Cropping & Assembly Behavior

- **Safe union `cropdetect` results:**
  - `enxertia_por_garfagem` (`960×540`): **`528:528:186:6`** (removes pillarbox borders while keeping wide title/credit cards intact — closing credits matched at `+1000 ms`!).
  - `pottery_02` (`1920×1080`): **`None`** (full 16:9).
  - `hexagonal_origami_box_part_1` (`1920×1080`): **`None`** (full 16:9).
  - `hexagonal_origami_box_part_2` (`1440×1080` actual via `ffprobe` vs `1920×1080` Wikimedia API metadata!): **`None`** (full 4:3).
- **Quarantined evidence across ALL 11 live Phase 1 windows:** **`0`** (zero base-100 drift, zero silent clamping!).
- **Multi-window / multi-video assembly:** Zero ID collisions, zero dropped refs, zero broken cycles, zero gaps across all 3 assembled packages; `6` grafting conflicts + `1` pottery conflict honestly preserved.

## 5. Three-Domain Live Extraction Results (`gemini-3.8-flash`, `phase1-general-v1`)

| Domain / Package | Windows / Media | Lang Detected | Stages / Actions / Claims / Evidence | Quarantined / Conflicts / Unc | Frozen Ref Recall (1-to-1) | Median / Max Abs Start Err | Term Recall | Cost (Cons. / Active) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Grafting Clip (1A)** `enxertia-p1-clip-v11` | `1` (`187–236s`) | `pt-BR` | `2 / 4 / 9 / 5` | `0 / 0 / 1` | `4/6` (66.7%)\* | `1000 ms` / `3000 ms` | `6/8` (75%) | `$0.0742` / `$0.0371` |
| **Grafting Full Seg (1B)** `enxertia-p1-full-segmented` | `5` (`0–248.8s`, cropped) | `pt-BR` (`pt` in 1 win)\*\* | `11 / 23 / 49 / 31` | `0 / 6 / 5` | **`6/7` (85.7%)** | **`2000 ms`** / `8000 ms` | `7/8` (87.5%) | `$0.4456` / `$0.2228` |
| **Pottery (2)** `pottery-p1-seq` | `2` (`120–215s`) | **`und`** (zero fabricated speech!) | `3 / 5 / 15 / 7` | `0 / 1 / 3` | **`3/3` (100%)** | **`1000 ms`** / `16000 ms` | **`5/5` (100%)** | `$0.1239` / `$0.0619` |
| **Origami Multi-Video (3)** `origami-p1-multivideo` | `3` across **2 videos** (`p1:30–125s`, `p2:0–55s`) | `en` | `5 / 8 / 18 / 14` | `0 / 0 / 1` | **`6/6` (100%)** | **`1000 ms`** / `12000 ms` | **`6/6` (100%)** | `$0.1909` / `$0.0954` |

*\*Stricter 1-to-1 greedy matching prevented a single 24s wrap span (`ev_04_wrap`) from double-counting `obs_03` and `obs_05` (compare Phase 0 non-exclusive matcher).*
*\*\*Assembly caught mixed `pt-BR` vs `pt` auto-detected tags across windows → `translation_field_coverage = 0.5` (flagged in Known Failures below).*

**Direct comparison — Phase 0 Run 3 (single-pass full grafting) vs Phase 1B (segmented grafting):**
- Clamped / quarantined timestamps: **`4` clamped** → **`0` clamped, `0` quarantined**
- Strict 1-to-1 event recall: **`3/7` (42.9%)** → **`6/7` (85.7%)**
- Median / max abs start error: **`4000 ms` / `53000 ms`** → **`2000 ms` / `8000 ms`**
- Grafting technique rubric (`fenda cheia`, `fenda vazia`, `inglês simples`): **`3/3`** → **`3/3`**
- Atomic claim epistemic breakdown: Phase 0 `11 observed_action` only → Phase 1B **`39 spoken_instruction` + `10 observed_action` claims** + `5` safety notes + `6` preserved terminology conflicts.

## 6. Media Provenance & Licensing Findings

| Asset | Creator / License | Upstream SHA-1 Verified? | Technical Specs (`ffprobe`) | Direct Inspection Findings |
| --- | --- | --- | --- | --- |
| `Enxertia_por_garfagem.webm` | Nevinho / CC BY-SA 3.0 | Yes | `960×540` VP8/Vorbis, `248.815s` | `pt-BR` outdoor instruction; pillarboxed portrait; closing credits `Colégio Agrícola / Campus Planaltina`. |
| `Pottery_02.webm` | daSupremo / CC BY-SA 4.0 | Yes | `1920×1080` VP9/Opus, `511.207s` | Clear overhead craft view; **live conversation in unverified Northern Ghana local language** (`und`); cultural/lineage knowledge not recoverable from video alone. |
| `Hexagonal_origami_box_part_1.ogv` | Slashme / CC BY-SA 3.0 | Yes | `1920×1080` Theora/Vorbis, `715.4s` | Clear English narration; glossy patterned magazine paper reduces crease contrast; FFmpeg warns of unmarked Theora keyframes (resolved by local VP9/Opus transcode). |
| `Hexagonal_origami_box_part_2.ogv` | Slashme / CC BY-SA 3.0 | Yes | **`1440×1080`** Theora/Vorbis, `677.24s` | Clear English narration building the **lid** using Part 1's finished body as sizing gauge; note `ffprobe` width is `1440` (API metadata listed `1920`). |

## 7. Representative Sanitized Excerpts & Anti-Fabrication Highlights

- **Pottery (`pottery_seq`, `source_language='und'`):**
  - `source_excerpt: null` on all 7 evidence items — **zero fabricated quotations**!
  - Atomic claims split cleanly into `11 observed_action` + `4 model_inference` (e.g., scraping rationale inferred rather than falsely marked `spoken_instruction`).
  - Preserved `conflict_01`: `"potter's rib / kidney scraper"` vs `"potter's rib / calabash scraper"`.
  - Uncertainties explicitly ask what local language is spoken and whether the scraper is gourd/wood/leather.
- **Origami (`origami_mv`, `mode='multi_video_assembled'`):**
  - Cross-part bridge from Part 1 body (`hexagonal_origami_box_part_1`) to Part 2 lid (`hexagonal_origami_box_part_2`) with zero dropped refs.
  - Caught Slashme's **real on-camera mistake and recovery** (`w02_ev_02_mistake_crease` → `w02_ev_03_recovery`) plus `1` explicit `RecoveryTransition`!
  - **Coaching unit recommendation for Act III:** Recommend starting the owner's live coaching demo with **Part 1's sheet-prep & hexagonal ring sequence (using plain two-tone origami paper, not glossy magazine print)** rather than the full 23-minute two-part box in a single live session. Request owner approval before scoping Act III's final target unit.
- **Grafting (`graft_full_seg`):**
  - Automatically surfaced `conflict_06` on `fenda vazia`: `"inverted cleft graft / saddle graft variant"` vs `"cleft graft"`!

## 8. Model IDs, Request Counts, Latencies & Separated Spending

- **Model ID (all Phase 1 calls):** `gemini-3.8-flash` (`prompt_version = phase1-general-v1`, `media_resolution = high`, `fps = 1.0`, `max_output_tokens = 16384`).
- **Two early HTTP `400 INVALID_ARGUMENT` rejections** (nested schema exceeded Gemini FSM state limit before `wire.py` slimming): `0` tokens billed server-side, conservatively reserved at `$0.149083` each (`$0.298166` total) in the Phase 1 ledger (never erased). `providers.py` was then fixed to record HTTP 400 at `$0.00` without retrying.

| Ledger | Entries (Live OK / HTTP 400) | Conservative USD (Jan 1 rate `$1.50/$7.50`) | Active USD (Dec 31 rate `$0.75/$3.75`) | Note |
| --- | --- | ---: | ---: | --- |
| **Phase 0** (`reports/local/budget-ledger.json`, untouched) | `3` (`3 / 0`) | `$0.450420` | `$0.225210` | Preserved baseline |
| **Phase 1** (`reports/local/phase1/budget-ledger.json`) | `13` (`11 / 2`) | **`$1.132736`** (`$0.834570` excl. 400 reserves) | **`$0.417284`** | **22.7% of `$5.00` cap** |
| **Project Total** | `16` (`14 / 2`) | **`$1.583156`** | **`$0.642494`** | API confirms tokens only; verify USD invoice in AI Studio / Cloud Billing console |

## 9. Known Failures & Verification Gaps

1. **BCP-47 subtag normalization in `assembly.py`:** `graft_full_seg` mixed `pt-BR` and `pt` across auto-detected windows, yielding `available_languages=['pt-BR', 'en', 'pt']` and `translation_field_coverage = 0.5`. Fix in Phase 2 by normalizing primary subtags when source windows agree on a language family.
2. **Overlap deduplication threshold conservative (`merged_dup_evidence=0`):** Adjacent windows paraphrased overlapping moments slightly differently (Jaccard `< 0.45`), so overlap intervals stayed side by side instead of merging. Fine-tuning dedup heuristics is straightforward in Phase 2.
3. **Pottery `max_abs_start_error_ms = 16000`:** Continuous scraping (`141–175s`) was split across two sub-clips (`140–157s` and `157–174s`); 1-to-1 matcher selected the second sub-clip (`+16s`).
4. **Origami patterned magazine paper:** Reduces crease/orientation contrast for CV coaching; recommend solid two-tone paper for Act III live session.
5. **No independent human/expert ground truth:** All 3 domains remain **`preliminary_unverified`** (bilingual `pt-BR`/English + horticultural expert for Act II; local Northern Ghana speaker + potter for Act I; real novice attempt for Act III).

## 10. Proposed Phase 2 Interface Requirements (`app/` + `worker/`)

Built directly on [app-contract.v1.schema.json](../schemas/app-contract.v1.schema.json) and [contract.d.ts](../packages/knowrelay_types/contract.d.ts):
- Video player synced to `media_cues` (supporting multi-video `media_id` switching for Origami Part 1/2).
- Procedure outline with collapsible `AtomicClaim` badges (`observed_action` / `spoken_instruction` / `model_inference`).
- Side-by-side language switcher (`pt-BR`/`en`, `und`/`en` honest non-verbal mode for Pottery).
- Glossary, uncertainty panel, conflict inspector, quarantined-evidence counter, and `review_summary` badge.
- Interactive `CoachingSessionState` checkpoints wired for Act III.
- Full Elastic Banana `WPS-01`–`WPS-28` compliance from inception.

## 11. Test & Security Scan Results

- `uv run ruff check packages tools tests`: **PASS** (`All checks passed!`)
- `uv run python tools/export_schemas.py --check`: **PASS** (`All 4 JSON Schemas match Pydantic models.`)
- `uv run pytest -v`: **PASS** (`60 passed`)
- `uv run python tools/secret_scan.py`: **PASS** (`0` publication findings, `0` history findings)

## 12. Requested Owner Approvals (Stopped Before Merge / Phase 2)

1. Review and approve merging `phase1/generalized-engine` into `main` (and pushing to `origin`).
2. Confirm Act III target coaching unit (Part 1 body/hexagonal-ring sequence with plain two-tone paper vs full 23-min two-part box).
3. Approve advancing into **Phase 2** (Vite + TypeScript Evidence Explorer Studio UI + Worker API using `AppPackageView` + `WPS-01`–`WPS-28`).
