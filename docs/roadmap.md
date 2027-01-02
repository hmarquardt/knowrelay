# KnowRelay Implementation Roadmap

> **Status note (2027-01-02):** This file preserves the original phase plan. The production application, budget-metered Gemini ingestion/transcription/translation, Studio, Practice, Google auth, admin controls, and canonical deployment pipeline are implemented and live. For current capabilities and limitations see [README.md](../README.md) and [Submission-Readiness Checklist](submission-readiness-checklist.md).

- **Plan date:** December 31, 2026
- **Internal completion target:** January 10, 2027, noon Central (~10 days remaining)
- **Competition deadline:** January 11, 2027, 1:59 AM Central

Prioritize a **functioning, honest end-to-end product** across the three acts over a broad feature inventory.

| Phase | Target Window | Core Scope | Exit Gate |
| --- | --- | --- | --- |
| **Phase 0** — Foundation & Spike | Dec 31 – Jan 1 | Monorepo, schema v1.0.0, media acquisition & direct inspection (Act II grafting video), budget guard, evaluator, secret scan. *Phase 0C–0E live run pending `GEMINI_API_KEY` + `$2.00` owner authorization.* | Schema & tests pass, media verified, dry-run cost estimate ready, live clip extraction validated once authorized. |
| **Phase 1** — Extraction Engine | Jan 1 – Jan 2 | Harden direct Gemini API pipeline (agentic/static video modes, clip chunking, flat wire DTO if needed), add Act I (`Pottery_02.webm`) & Act III (`Hexagonal_origami_box_part_1/2.ogv`) ingestion and real `KnowledgePackage` JSON generation. | All three acts produce schema-valid, evidence-linked packages within approved budget. |
| **Phase 2** — Studio UI & Review | Jan 3 – Jan 4 | Vite + TypeScript frontend (`app/`) and minimal Worker API (`worker/`) for browsing stages, actions, side-by-side source/English views, timestamped video evidence jumps, uncertainty badges, and human review status. | Local build passes WPS-01–WPS-18 basics; zero fabricated expert confirmations. |
| **Phase 3** — Interactive Coaching | Jan 5 – Jan 6 | Novice step-by-step apprenticeship flow + native Gemini Live API (`gemini-3.8-live` / `gemini-4-live`) session integration for Act III origami coaching. Authenticated, rate-limited Worker session token/proxy. | Owner completes a real unscripted origami coaching attempt (honestly documented, warts and all). |
| **Phase 4** — Three-Act Integration & Eval | Jan 7 | Integrate Acts I–III cohesively; run preliminary evaluations + held-out Wikibooks crochet benchmark (video-only input, written guide held out). Flag any human-review gaps honestly. | Reproducible evaluation reports for all acts + crochet benchmark. |
| **Phase 5** — Polish, A11y & Security | Jan 8 – Jan 9 | Full `WPS-01`–`WPS-28` compliance: inline SVG favicon, `1200×630` PNG social card, OG/X/canonical/robots/sitemap, Playwright viewport/contrast/focus/44px target checks, CSP/security headers, secret scan. | Zero blocking `WPS-*` failures in `web_standard_check.py check-build --browser`. |
| **Phase 6** — Deploy & Submission | Jan 9 – Jan 10 noon | Owner-approved CFLab Analytics site registration (check existing Sites first), isolated preview verification, gated `main` production deploy, live `check-live` smoke test matching exact commit SHA, demo video & submission packet. | Verified live URL + submission ready before Jan 10 noon Central buffer. |

## Scope-Cut Guardrails (If Time Compresses)

1. Keep Act I & Act II **read-only evidence-backed packages** (no live coaching needed for archival videos).
2. Keep Act III Gemini Live coaching scoped to a single focused origami fold sequence if full box coaching hits latency or quota friction.
3. Defer multi-user accounts, persistent cloud DBs, and public user-video uploads beyond the hackathon deadline.
