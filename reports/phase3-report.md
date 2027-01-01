# Phase 3 Completion Report — Live Interactive Apprenticeship

**Date:** 2026-12-31  
**Project:** KnowRelay (*Human knowledge. Passed forward.*)  
**Branch:** `phase3/live-interactive-apprenticeship` (branched from merged `main` at `670c191051641e6ab29e9ff12120b99b6491e83a`)  
**Status:** Technical integration complete & locally verified — **human novice learning outcome remains `preliminary_unverified` pending the owner's real live session.**  
**Phase 3 Spend:** **`$1.149174`** conservative (`$1.013976` Origami extraction / `$2.50` cap + `$0.135198` Gemini Live / `$2.00` cap; total **`$4.50`** cap — **25.5% used**).

---

## 1. Phase 2 Merged Commit & CI Verification

- **Phase 2 merged commit on `main`:** `670c191051641e6ab29e9ff12120b99b6491e83a`
- **Remote synchronization:** Verified local `main == origin/main` after fast-forward merge and push.
- **GitHub Actions validation (`Validate`):** Passed on `main` in **13s**.
- **Phase 3 branch:** `phase3/live-interactive-apprenticeship` (local only — **not** merged or pushed).

---

## 2. Phase 3A — Complete Origami Part 1 Extraction & Coaching Unit

- **Package:** `origami-p3-part1-full` (`reports/local/phase3/origami_part1_full.package.json`, git-ignored, validated against `schemas/knowledge-package.v1.schema.json`).
- **Contiguous Coverage:** `00:00.0–11:54.0` (`714.0s` of `715.4s` source video `File:Hexagonal_origami_box_part_1.ogv`, `Slashme`, CC BY-SA 3.0) across **16 overlapping windows**:
  - 3 cached head windows (`0–35s`, `30–85s`, Phase 1's cached `75–125s` reused at `$0.00` after a glossy-magazine photo triggered `FinishReason.SAFETY` on re-extraction).
  - 13 new Phase 3 tail windows (`115–715.4s`) — **13/13 succeeded, 0 safety blocks, 0 gaps, 0 quarantined timestamps.**
- **Extracted Structure:**
  - `25` stages, `44` actions (chronologically sorted `00:20 → 11:54` by earliest evidence timestamp), `93` atomic claims (`75 spoken_instruction`, `17 observed_action`, `1 model_inference`), `73` evidence intervals, `23` terminology entries, `9` recovery transitions (including creator's real mistake recovery at `01:25–01:45` and ring-interlock/base-buckle recoveries), `7` open uncertainties, `2` terminology conflicts (`one eighth`, `sixths`).
- **Internal Source Review:** Verified against 7 extracted stills (`verify_frames/frame_{15,100,180,300,450,600,690}s.jpg`) and full source-aligned `playable_full.webm` (`37.4 MB`, exact `00:11:55.40` VP9/Opus). Documented honestly in [origami-coaching-unit.md](file:///Users/hmarquardt/knowrelay/docs/origami-coaching-unit.md) — **internal source review, not independent origami-expert verification.**
- **Remaining Gaps:** Part 2 lid beyond `00:55` remains stretch scope. Minor `10s` overlap duplications across adjacent windows (e.g., `520–530s` double-fold edge) are preserved transparently pending human curation.

---

## 3. Phase 3B — Gemini Live Interactions API Technical Spike

Documented in [live-api-spike.md](file:///Users/hmarquardt/knowrelay/docs/live-api-spike.md):

- **SDK Isolation:** Kept Python `google-genai` at **`2.33.0`**; installed **`@google/genai@3.12.0`** isolated inside `app/` for browser `InteractionWebRTCTransport`.
- **Selected Model:** **`gemini-live-1`** (over `gemini-live-duplex-1`):
  - `gemini-live-1`: `402 ms` create, `142 ms` ephemeral `auth_token`, `154 ms` WS connect, **`480 ms`** first feedback (audio + transcript), native structured `function_call` (`report_observation`), supports discrete text questions + continuous media, **`~$0.045/min`** conservative.
  - `gemini-live-duplex-1`: connected in `200 ms` but returned **`"Text and discrete content inputs are not supported for this model."`** (`invalid_request`) and costs ~2.6× more (`~$0.12/min`).
- **Key Wire Discoveries:**
  1. Server emits JSON events as **UTF-8 `bytes` frames** (must decode UTF-8 before treating as raw audio).
  2. First WS frame must be `{"event_type": "interaction.connect", "id": "<interaction_id>"}`.
  3. Inline `{"type": "image"}` inside `input.content` is **ignored** by `gemini-live-1`; frames must be sent via `input.video.append` (`stream_id: "camera"`, max `1 FPS`, raw JPEG `< 48 KiB`) with `~1.1s` buffer before discrete text input.
  4. Cancellation event uses British spelling `"interaction.cancelled"`.

---

## 4. Phase 3C — Deterministic Coaching Engine & Observation Schema

- Added [live_coaching.py](file:///Users/hmarquardt/knowrelay/packages/knowrelay_core/live_coaching.py), exported [live-observation.v1.schema.json](file:///Users/hmarquardt/knowrelay/schemas/live-observation.v1.schema.json), and mirrored in [coachingEngine.ts](file:///Users/hmarquardt/knowrelay/app/src/lib/coachingEngine.ts) + [contract.ts](file:///Users/hmarquardt/knowrelay/app/src/types/contract.ts).
- Validates every model-returned `LiveObservation` against canonical package IDs: rejects fabricated action/evidence IDs, blocks prerequisite-skipping `proposed_next_action_id`, and keeps **`requires_learner_confirmation = true`** so AI proposals remain strictly advisory.
- Browser driver [geminiLiveAdapter.ts](file:///Users/hmarquardt/knowrelay/app/src/lib/geminiLiveAdapter.ts) implements `CoachingObserverAdapter` with `@google/genai` `InteractionWebRTCTransport`, explicit opt-in camera/mic, device selector, pause/mute controls, `< 48 KiB` JPEG `input.video.append` snapshot delivery, `function_call` loop (`report_observation`, `get_step_context`, `get_recovery_guidance`, `get_source_evidence`), and full cleanup on Stop or `beforeunload`.

---

## 5. Phase 3E — Authentication, Privacy & Termination Boundaries

Documented in [live-security-and-limits.md](file:///Users/hmarquardt/knowrelay/docs/live-security-and-limits.md):

- Implemented owner-authenticated, fail-closed `POST /api/live/sessions` and `POST /api/live/sessions/:id/terminate` in both [worker/src/index.ts](file:///Users/hmarquardt/knowrelay/worker/src/index.ts) and [app/localDevPlugin.ts](file:///Users/hmarquardt/knowrelay/app/localDevPlugin.ts):
  - Constant-time Bearer compare against `KNOWRELAY_OWNER_TOKEN` (`>= 16` chars; `503` if unset, `401` if invalid).
  - Exact same-origin `Origin` check + `X-KnowRelay-CSRF: 1` (`403`).
  - Model allowlist (`gemini-live-1`, `gemini-live-duplex-1`), slug validation, max duration `15..300s`, concurrency=`1`, rate limit=`6/hr`, conservative cost reservation, `Cache-Control: no-store`.
- **Empirical Termination Finding:** `POST /v1beta/interactions/{id}/cancel` returned **HTTP `400`** (`"Cancelling this interaction is not supported."`) on both models; **`DELETE /v1beta/interactions/{id}` returned HTTP `200 OK`** (`358 ms` / `311 ms`) and closed `gemini-live-1` with `interaction.cancelled`. Because Worker isolate state is non-durable without KV/Durable Objects, **Live coaching remains strictly owner-only (never anonymous public).**
- **Route-Scoped Headers:** `Permissions-Policy: camera=(self), microphone=(self)` and `generativelanguage.googleapis.com` `connect-src` apply **only** to `/learn/*`; all other routes remain locked (`camera=(), microphone=()`).
- Zero raw learner audio/video stored; ephemeral `auth_token` and owner token live strictly in memory.

---

## 6. Controlled Real Gemini Live Evaluation Results (`replay_eval`)

Script: [eval_live_coaching.py](file:///Users/hmarquardt/knowrelay/tools/eval_live_coaching.py) · Output: `reports/local/phase3/live-eval.json` (git-ignored) · Label: `technical_replay_eval_not_human_session`.

| Scenario (`gemini-live-1`) | Setup | 1st Feedback | Tool Category | Real Perception & Guardrail Outcome | `DELETE` / Cancelled | Cost |
| --- | ---: | ---: | --- | --- | --- | ---: |
| `visible_origami_frame` (`00:45`) | `572 ms` | **`472 ms`** | `consistent_with_expected_state` | Correctly described *"Two hands are holding a printed sheet of paper over a dark surface..."*; valid `ev_tear_01` & `act_pinch_quarter`; `requires_learner_confirmation: true` | `200` / `true` | `$0.0050` |
| `occluded_dark_frame` | `541 ms` | **`643 ms`** | `insufficient_visibility` | Honestly reported *"completely black with no visible paper or hands"*; `advisory_ai_consistent: false` | `200` / `true` | `$0.0043` |
| `clarification_and_skip_attempt` | `563 ms` | **`675 ms`** | `learner_question` | Recognized creasing + question + skip request; deterministic guard blocked premature transition to `act_pinch_quarter` | `200` / `true` | `$0.0052` |

---

## 7. Interactive Apprenticeship UI & Visual Review

- Upgraded [learn.ts](file:///Users/hmarquardt/knowrelay/app/src/pages/learn.ts) (defaults to `origami-p3-part1-full` locally) with zero inline `style="..."` attributes: current task & synced `playable_full.webm`, explicit opt-in camera/mic & in-memory owner token controls, live preview, active status badge, Pause/Mute/Check Fold/Stop, `<audio autoplay>`, accessible live transcript, structured `LiveObservation` card, "Ask the coach", "Show source demo", and explicit **AI-Observed Consistent (Advisory)** vs **Learner Confirmed** distinction.
- Visual inspection of `learn-origami-p3-desktop.png` caught and fixed:
  1. **Chronological ordering:** Sorted `origami-p3-part1-full` actions/stages strictly by earliest evidence timestamp (`00:20 → 11:54`) in [assemble_origami_part1.py](file:///Users/hmarquardt/knowrelay/tools/assemble_origami_part1.py).
  2. **`[hidden]` flexbox override:** Added `[hidden] { display: none !important; }` in [studio.css](file:///Users/hmarquardt/knowrelay/app/src/styles/studio.css) so the camera placeholder centers cleanly.
  3. **Footer copy:** Updated [brand.ts](file:///Users/hmarquardt/knowrelay/app/src/lib/brand.ts) from Phase 2 to Phase 3 status.

---

## 8. Costs by Category & Preserved Project Ledgers

| Category / Phase | Entries | Conservative Est. (Jan 1 rate) | Active Rate Est. (Dec 31) | Authorized Cap |
| --- | ---: | ---: | ---: | ---: |
| Phase 0 (preserved) | 3 | `$0.450420` | `$0.225210` | `$2.00` |
| Phase 1 (preserved) | 13 | `$1.132736` | `$0.417284` | `$5.00` |
| Phase 2 | 0 | `$0.000000` | `$0.000000` | `$0.00` |
| **Phase 3 — Origami Extraction** | 17 | **`$1.013976`** | **`$0.506988`** | **`$2.50`** |
| **Phase 3 — Gemini Live (spike + eval)** | 14 | **`$0.135198`** | — | **`$2.00`** |
| **Phase 3 Subtotal** | **31** | **`$1.149174`** | — | **`$4.50` (25.5%)** |
| **Cumulative Project Total** | **47** | **`$2.732330`** | — | — |

USD invoices must be confirmed in Google AI Studio / Cloud Billing console; all phase ledgers remain separate under git-ignored `reports/local/`.

---

## 9. Owner Testing Instructions & Verification Status

- Step-by-step instructions prepared in [owner-live-test-guide.md](file:///Users/hmarquardt/knowrelay/docs/owner-live-test-guide.md).
- **Honest status:** Technical Live integration and replay evaluations are complete. **Hank's real novice hexagonal origami box test has NOT yet occurred**, so human learning outcomes are explicitly labeled **`preliminary_unverified`**.

---

## 10. Test & Audit Results

All validation gates run and reported in the completion message (schemas, Ruff, pytest, app typecheck/build/test, Worker test, Elastic Banana `web_standard_check.py`, Playwright E2E across `1440px` & `390px`, and `secret_scan.py`).

---

## 11. Remaining Risks, Limitations & Recommended Phase 4 Scope

- **Glossy patterned paper & occlusion:** Source video's printed magazine paper creates glare and subtle crease contrast (and triggered one `SAFETY` block on re-extraction); advise solid matte paper in owner sessions.
- **No durable Worker quota store yet:** Per-isolate memory is insufficient for anonymous public Live coaching — keep Live strictly owner-gated.
- **Recommended Phase 4 scope:** Conduct and record the owner's real novice Act III test, curate any duplicate `10s` overlap actions in `origami-p3-part1-full`, run bilingual review on Grafting (`pt-BR`↔`en`), consider dedicated Cloudflare R2 hosting for ShareAlike-reviewed `.webm` playback, and finalize competition submission assets and software license decision.
