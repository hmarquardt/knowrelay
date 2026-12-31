# KnowRelay — Phase 0 & Continuation Completion Receipt

- **Date:** 2026-12-31
- **Status:** **Phase 0 Complete (Foundation + Live Extraction Feasibility Gate Passed with Documented Failure Modes)**
- **Authorized Spending Ceiling:** **`$2.00 USD`** cumulative hard cap
- **Live Gemini Requests Executed:** **`3`** (`3` succeeded on Attempt 1; `0` retries; `0` failed requests)
- **Cumulative Conservative Estimated Spend (Jan 1, 2027 standard rate `$1.50/$7.50`):** **`$0.450420 USD`** (22.5% of ceiling)
- **Cumulative Active-Rate Estimated Spend (Dec 31, 2026 intro rate `$0.75/$3.75`):** **`$0.225210 USD`**
- **Confirmed USD Billing Invoice:** **Not returned by Gemini API** — token counts are confirmed via API `usage_metadata`; actual billed USD must be confirmed in Google AI Studio / Cloud Billing console.

---

## 1. Repository & Git Status

- **Local path:** `/Users/hmarquardt/knowrelay` (`main`, `PUBLIC`)
- **Remote:** `origin -> git@github.com:hmarquardt/knowrelay.git`
- **Foundation commit (approved):** `a28d6b50f4e913ae80020e705e1443e833f824eb`
- **Unchanged boundaries:** Public visibility maintained; software license deferred pending competition rules review; zero Cloudflare/DNS/CFLab Analytics/production deployment/social posting.
- **Private/excluded artifacts (git-ignored):** `.env`, `media/raw/`, `media/derivatives/`, `reports/local/` (raw wire JSON, compiled packages, audits, eval JSONs, `budget-ledger.json`).

## 2. Live Extraction Architecture & Frozen Evaluation Reference

- **Frozen reference (created before any live API call):** `evaluation/frozen_observational_reference.v1.json` — labeled `preliminary_observational_reference` (`independently_validated_ground_truth: false`, `exclude_from_extraction_prompt: true`). Never read or injected into Gemini prompts.
- **Wire DTO + deterministic compiler:** `packages/knowrelay_core/wire.py` (`ExtractedDraftPackage`) avoids `dict[str, ...]` / `HttpUrl` / brittle regexes inside Gemini `response_schema`, then deterministically maps clip offsets, injects verified `SourceMediaRecord` metadata from `MediaManifest`, checks DAG cycles and timestamp bounds, downgrades unsupported `independently_verified_fact` claims, and validates against `schemas/knowledge-package.v1.schema.json`.
- **Custom FPS wiring:** `packages/knowrelay_core/providers.py` passes video via `types.Part(file_data=..., video_metadata=types.VideoMetadata(fps=fps))` and checks `BudgetGuard` before every attempt/retry.
- **Cropping geometry measured (`cropdetect`):** Active portrait phone footage is `400×528` at `(x=280, y=6)` inside `960×540`; wide title/credit cards spill to `640×528`. Run 2 used `crop=480:540:240:0`; Run 3 used original uncropped `960×540` to preserve full closing credit card text.

## 3. Model Configuration, Token Usage & Cost Summary

- **Model ID (all 3 live runs):** `gemini-3.8-flash` (verified via zero-cost `client.models.list()`)
- **Provider / Prompt version:** `gemini_direct` / `phase0-extract-v2` (`response_mime_type="application/json"`, `response_schema=ExtractedDraftPackage`)
- **Pricing verified (2026-12-31 `ai.google.dev/gemini-api/docs/pricing`):** `$0.75/1M` in & `$3.75/1M` out through 2026-12-31; `$1.50/1M` in & `$7.50/1M` out starting 2027-01-01.

| Run | Target | Crop / Res / FPS | Latency | Input Tok | Output Tok | Thinking Tok | Conservative USD (Jan 1) | Active USD (Dec 31) |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Run 1 (Baseline)** | `representative_clip_01` (`49.015s`, offset `187s`) | uncropped `960×540` / `high` / `1.0` | `70.1s` | `14,747` | `8,832` | `904` | `$0.095141` | `$0.047570` |
| **Run 2 (Improved)** | `representative_clip_01_cropped` (`49.015s`, offset `187s`) | `crop=480:540:240:0` / `high` / `2.0` | `71.4s` | `26,801` | `8,589` | `1,526` | `$0.116064` | `$0.058032` |
| **Run 3 (Full Video)** | `enxertia_por_garfagem.webm` (`248.815s`, offset `0s`) | uncropped `960×540` / `high` / `1.0` | `250.0s` | `72,247` | `16,893` | `553` | `$0.239215` | `$0.119608` |
| **Total** | — | — | `391.5s` | `113,795` | `34,314` | `2,983` | **`$0.450420`** | **`$0.225210`** |

## 4. Evaluation Outcomes (All Labeled `preliminary_unverified`)

| Metric | Run 1 (Clip, `fps=1.0`) | Run 2 (Cropped Clip, `fps=2.0`) | Run 3 (Full Video, `fps=1.0`) |
| --- | ---: | ---: | ---: |
| Schema valid / DAG valid | Yes / Yes | Yes / Yes | Yes / Yes |
| Stages / Actions / Evidence / Terms / Uncertainties | 3 / 4 / 6 / 5 / 1 | 2 / 4 / 6 / 5 / 2 | 4 / 11 / 14 / 8 / 3 |
| Compilation audit repairs | `0` dropped, `0` clamped | `0` dropped, `0` clamped | `0` dropped, **`4` clamped** |
| Unsupported assertions (missing evidence link) | `0` | `0` | `0` |
| Shared node-ID `pt-BR` ↔ `en` alignment | `100%` (`missing_en=[]`) | `100%` (`missing_en=[]`) | `100%` (`missing_en=[]`) |
| Frozen reference events matched (raw timestamps) | **`6/6` (100%)** | **`6/6` (100%)** | **`3/7` (42.9%)**\* |
| Median / max abs start offset error | `1000 ms` / `2500 ms` | **`750 ms`** / `5000 ms`\*\* | `4000 ms` / `53000 ms`\* |
| Frozen reference `pt-BR` term recall | `6/8` (75%)\*\*\* | `6/8` (75%)\*\*\* | **`8/8` (100%)** |
| Full-video grafting technique rubric | N/A (clip has 1) | N/A (clip has 1) | **`3/3` (`fenda cheia`, `fenda vazia`, `inglês simples`)** |

*\*Critical Run 3 root cause discovered (NOT patched in evaluation score):* Gemini encoded `MM:SS` timestamps as base-100 millisecond integers once `MM >= 1` (`03:04` → `304000` instead of `184000`; `03:17` → `317000`; `03:45` → `345000`; `03:56` → `356000`). The compiler honestly clamped the 4 timestamps past `248815 ms`.
*\*\*In Run 2, `ev_04_alignment_quote` started at `209000 ms` (when the quote itself is spoken) vs `204000 ms` (when wrapping began); `obs_02_scion_mating` tightened from `1500 ms` → `500 ms` error.*
*\*\*\*`fitilho` was spoken earlier than the `187–236s` clip window; `saquinho de dindin` was present in both clip runs' terminology/evidence but split across ellipses in Run 1's excerpt.*

## 5. Representative Sanitized Bilingual Excerpts (Shared Node IDs)

- **Clip node `term_saquinho_dindim` (Run 2):**
  - `pt-BR`: `"saquinho de dindin"`
  - `en` literal: `"little bag of dindin"`
  - `en` technical: `"ice-pop / freezer-pop plastic sleeve (humidity chamber)"`
- **Full-video node `act_fenda_vazia_demo` (Run 3, stage `stg_fenda_vazia`):**
  - `pt-BR`: `"Na fenda vazia, faça a cunha no porta-enxerto (de baixo para cima) e a fenda no garfo; note que não é uma técnica muito utilizada comercialmente."`
  - `en` literal title: `"Demonstrate the empty cleft graft"`
  - `en` technical title: `"Demonstrate saddle/notch cleft variant (fenda vazia)"`
- **Full-video node `act_tie_union` (Run 3, stage `stg_fenda_cheia`):**
  - `pt-BR`: `"Enrole o fitilho plástico com firmeza em volta da área enxertada para fechar a fenda, imobilizar o garfo e vedar contra a entrada de água."`
  - `en` technical: `"Bind the union firmly under tension with plastic grafting tape to press cambial zones together and seal out rainwater and fungal entry."` *(Note: `"and fungal entry"` is an unflagged model inference beyond the spoken Portuguese!)*

## 6. Documented Failure Modes & Limitations

1. **Base-100 `MM:SS` → ms timestamp drift on videos > 60s** (Run 3): `03:56` emitted as `356000 ms` instead of `236000 ms` (+40s error per minute). **Must fix in Phase 1** by requesting `"MM:SS"` strings and parsing deterministically in Python + preferring segmented clip extraction.
2. **Clip-relative timestamps leaking into prose fields** (`00:36-00:38` inside `why_unresolved` in Run 2 despite structured fields being offset-mapped).
3. **Action-level epistemic flattening:** Gemini tagged 100% of `actions` as `observed_action` (though `evidence` correctly mixed `observed_action` and `spoken_instruction`).
4. **Minor unverified over-inferences:** `"Parafilm"` (brand) in Run 1, `"razor blade"` in Run 2, `"and fungal entry"` in Run 3's technical English translation.
5. **Inconsistent `fenda vazia` technical equivalent:** `"cleft graft"` (Run 1) vs `"cleft graft (terminal cleft)"` (Run 2) vs `"saddle graft / inverted cleft graft"` (Run 3) — requires horticultural expert review.
6. **Cropping trade-off:** `crop=480:540:240:0` + `fps=2.0` improved student Q&A capture, tightened median clip timestamp error (`1000` → `750 ms`), and surfaced the occluded tape knot (`unc_tape_knot`), at +22% conservative cost (`$0.0951` → `$0.1161`). However, wide title/credit cards exceed `480px` width.
7. **Evaluation status:** No bilingual Portuguese–English or horticultural expert verification has occurred; all results remain **`preliminary_unverified`**.

## 7. Updated Technical Feasibility Assessment

**Feasible and strongly validated for Phase 1**, with clear deterministic engineering mitigations:
- Direct `gemini-3.8-flash` video understanding + flat wire DTO + deterministic Python compiler reliably produces schema-valid, bilingual, shared-node-ID procedural knowledge packages on the **first attempt** for **~$0.09–$0.24 conservative per video/clip**.
- Multimodal Portuguese-to-English domain preservation (`inglês simples`, `fenda cheia`, `fenda vazia`, `porta-enxerto`, `garfo`, `fitilho`, `saquinho de dindin`, `desfolha`, `índice de pegamento`) is strong enough for a real interactive studio demo — *as long as* epistemic labels, uncertainty warnings, and human-review status remain visible and honest.

## 8. Recommended Phase 1 Implementation Scope

1. **Replace `start_ms`/`end_ms` in wire DTO with strict `"MM:SS"` strings**, parsed deterministically to `ms` in `wire.py`, eliminating the base-100 millisecond bug completely.
2. **Adopt segmented clip extraction** (~45–60s windows with overlap and deterministic `clip_offset_ms`) + optional `crop=640:540:160:0` (keeps wide title/credit cards intact while trimming pillarbox bars) and `fps=2.0` for high-motion hands-on segments.
3. **Add prompt & audit checks** separating spoken-derived actions (`spoken_instruction`), visual actions (`observed_action`), and inferred causal additions (e.g., `"fungal entry"`), plus flagging unverified brand names.
4. **Fix clip-relative prose timestamp drift** (instruct model to avoid prose timestamps or emit `[ev_id]` tokens rendered deterministically by the UI).
5. **Acquire and inspect Act I (`Pottery_02.webm`) and Act III (`Hexagonal_origami_box_part_1/2.ogv`)**, transcoding `.ogv` → `.webm` locally if needed, and extract real Phase 1 knowledge packages for all three acts.
