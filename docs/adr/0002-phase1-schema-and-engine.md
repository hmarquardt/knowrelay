# ADR 0002 — Phase 1 Generalized Engine, Strict Timestamps & Schema v1.1.0

- **Status:** Implemented on branch `phase1/generalized-engine` (awaiting owner review before merge to `main`)
- **Date:** 2026-12-31
- **Supersedes / extends:** [ADR 0001](0001-phase0-architecture.md)

## Context

Phase 0 validated direct `gemini-3.8-flash` multimodal extraction on Act II Brazilian fruit tree grafting, while surfacing four concrete engineering gaps:
1. Base-100 `MM:SS` → millisecond hallucination on videos > 60s (`03:56` emitted as `356000 ms` instead of `236000 ms`), triggering silent clamping.
2. Single-pass full-video latency (~250s) and clip-relative timestamps leaking into free-text prose.
3. Action-level epistemic flattening (all Phase 0 actions tagged `observed_action`, bundling visual actions, spoken rationales, and model-inferred details together).
4. Domain-specific grafting prompt assumptions and non-exclusive event matching in the preliminary evaluator.

## Decisions

1. **Strict elapsed-time string contract + quarantine (Phase 1A):**
   - `ExtractedEvidence` now emits `start_time` / `end_time` (`MM:SS`, `MM:SS.f..fff`, or `HH:MM:SS.f..fff`).
   - `knowrelay_core/timestamps.py` rejects bare integers, negative values, seconds `>= 60`, missing leading zeroes, reversed ranges, and out-of-window timestamps without guessing encodings.
   - Invalid evidence is **quarantined** into `KnowledgePackage.quarantined_evidence` and `CompilationAudit.quarantined_evidence` — never silently clamped.
   - Raw clock patterns in model prose are detected and replaced with `[ev_id]` citation tokens.

2. **Configurable segmentation & deterministic multi-window/multi-video assembly (Phase 1B):**
   - `knowrelay_core/segmentation.py` partitions media into deterministic overlapping windows (`55s` default, `10s` overlap, tail merging `< 15s`) and computes safe even-aligned **union bounding boxes** for pillarboxing (preserving wide title/credit cards while trimming dead borders).
   - `knowrelay_core/assembly.py` namespaces IDs deterministically (`w01_...`), deduplicates high-overlap/high-similarity evidence and actions, merges shared terminology, wires cross-window sequential edges, flags coverage gaps `> 20s`, and **preserves divergent overlapping observations** as explicit `ConflictingObservation` items rather than silently discarding disagreements.

3. **Domain-independent extraction prompt & audio honesty (Phase 1C):**
   - `knowrelay_core/prompts.py` contains zero domain-specific assumptions; optional `domain_context` is runtime configuration only.
   - Supports `source_language = "auto"` / `"und"`, silent/ambient footage, multiple speakers (`speaker_label`), and explicit `excerpt_type` (`verbatim_quotation`, `reconstructed_summary`, `none`).

4. **Schema v1.1.0 — Claim-level epistemic integrity (Phase 1D):**
   - Backwards compatible with Phase 0 `1.0.0` packages (`schema_version: Literal["1.0.0", "1.1.0"]`).
   - Adds `AtomicClaim`, `SafetyNote`, `RecoveryTransition` (non-linear retry/fallback edges kept separate from the acyclic forward dependency DAG), `ConflictingObservation`, `QuarantinedEvidenceRecord`, and `AssemblyMetadata`.
   - Compact wire DTO (`wire.py`) flattens nested `LocalizedText` on secondary fields to stay within Gemini's constrained-decoding FSM state limit while compiling into rich canonical `v1.1.0` records.

5. **Separated Phase 1E evaluation metrics & 1-to-1 matching guard:**
   - Renames and separates structural evidence-reference coverage (`!= zero hallucinations`), translation field coverage (`!= verified translation accuracy`), unsupported factual assertions, epistemic counts (`epistemic_accuracy_verified: false`), and 1-to-1 greedy event matching with `max_width = 35000 ms` so broad intervals cannot inflate recall.

6. **Separate phase ledgers & hash-keyed local caching (Phase 1G):**
   - Phase 0 ledger (`reports/local/budget-ledger.json`) remains untouched.
   - Phase 1 uses `reports/local/phase1/budget-ledger.json` (`$5.00` hard cap) and `reports/local/phase1/cache/`.
   - Deterministic HTTP `400` schema rejections are recorded at `$0.00` and NOT retried.

7. **Portable application contract (Phase 1H):**
   - `knowrelay_core/app_contract.py` (`AppPackageView`), `schemas/app-contract.v1.schema.json`, `packages/knowrelay_types/contract.d.ts`, and synthetic examples in `schemas/examples/` define the exact Phase 2 frontend/Worker interface.
