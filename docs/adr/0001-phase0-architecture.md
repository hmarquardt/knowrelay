# ADR 0001 — Phase 0 Architecture & Canonical Pipeline

- **Status:** Proposed (Phase 0 baseline)
- **Date:** 2026-12-31
- **Decision owners:** Hank Marquardt

## Context

KnowRelay must convert real-world recorded demonstrations (starting with a 4m08s Brazilian Portuguese fruit tree grafting video) into reusable, evidence-backed, multilingual procedural knowledge packages, and later support live audiovisual coaching for a novice learner (Act III). The architecture must respect a tight 10-day hackathon schedule (deadline January 11, 2027, 1:59 AM Central), keep costs strictly bounded, and comply with Elastic Banana `WPS-01`–`WPS-28`.

## Decisions

1. **Single monorepo (`hmarquardt/knowrelay`):** Keeps schemas, extraction tools, evaluation rubrics, docs, and future `app/` + `worker/` in sync without cross-repo drift.
2. **Deterministic software around well-defined AI inference:**
   - Core models, validation, media hashing, cost estimation, spending guardrails, and structural evaluation are deterministic Python (`uv`, Pydantic v2, JSON Schema Draft 2020-12, `ffmpeg`/`ffprobe`).
   - AI inference is isolated behind a narrow `InferenceProvider` interface returning schema-validated `KnowledgePackage` JSON.
3. **Canonical 9-stage knowledge pipeline:**
   Media ingestion → provenance verification → multimodal observation → procedural extraction → evidence association → uncertainty classification → validation → multilingual presentation → interactive learner coaching.
4. **Shared stable node IDs across languages:**
   Each `ProceduralStage`, `ProceduralAction`, `DomainTerm`, `EvidenceReference`, and `UncertaintyItem` has a language-independent ID. Source-language text (`pt-BR`) and target translations (`en`, etc.) live side by side inside `LocalizedText` on each node, preventing disconnected per-language graph copies.
5. **Epistemic honesty in the schema:**
   Every node/evidence item is typed as `observed_action`, `spoken_instruction`, `model_inference`, or `independently_verified_fact` (the last requires a non-empty `verification_source`). Unresolved expert questions cannot be marked `resolved_by_human_expert` while `human_review.status == "unreviewed"`.
6. **Direct Gemini API as preferred production provider:**
   `google-genai` SDK with Files API upload/poll/delete and structured JSON output (`response_schema`). Official `gemini-3.8-flash` / `gemini-3.5-flash-lite` support multimodal video understanding and agentic video routing; `gemini-3.8-live` / `gemini-4-live` are planned for Phase 3 Act III live coaching.
7. **OpenRouter as optional dev/comparison provider only:**
   Stubbed behind `OpenRouterProvider` for optional comparison once competition eligibility is confirmed; not required for operation and cannot run native Gemini Live bidirectional sessions.
8. **Deferred frontend and Worker provisioning:**
   Vite + TypeScript (`app/`) and Cloudflare Workers (`worker/`) remain deferred to Phase 2+. No external databases, queues, or microservices are added unless justified by concrete need.
9. **Fail-closed budget guard:**
   `BudgetGuard` refuses paid calls when `authorized_ceiling_usd <= 0`, when projected spend exceeds the ceiling, or when request count exceeds `max_requests`. Usage is persisted locally in git-ignored `reports/local/budget-ledger.json`.

## Reversal Criteria

- If direct `google-genai` structured output cannot faithfully serialize the full nested `KnowledgePackage` schema (e.g., schema complexity limits on `dict[str, TranslationEntry]`), introduce a flat list-based wire DTO (`translations: list[TranslationEntry]`) for Gemini decoding and deterministically map it into `KnowledgePackage` v1.0.0.
- If 1 FPS static sampling misses critical grafting blade angles or origami creases, increase clip-local FPS or adopt targeted multi-pass clip extraction / agentic video mode where supported.
