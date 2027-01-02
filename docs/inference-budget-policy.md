# Inference Budget & Cost Policy

## 1. Gemini Pricing Used Conservatively (verified 2026-12-31)

| Model ID | Paid Input (per 1M tok) | Paid Output (incl. thinking) | Notes |
| --- | --- | --- | --- |
| `gemini-3.8-flash` | **`$1.50` starting 2027-01-01** (`$0.75` intro through 2026-12-31) | **`$7.50` starting 2027-01-01** (`$3.75` intro) | Default multimodal model for extraction, dedicated full transcription, evidence/transcript translations, and Studio support. Conservative standard rate used in all current estimates. |
| `gemini-3.5-flash-lite` | `$0.30` | `$2.50` | Lower-cost selectable extraction model; same strict schema/validation pipeline. |
| `gemini-live-1` | ~`$3.00` audio/input | ~`$12.00` output | Live coaching; conservative per-minute session reservation used in D1. |
| `gemini-live-duplex-1` | ~`$1.50` input | ~`$7.50` output | Audio/video-only Live mode with higher conservative session reservation. |

Pricing source: official Gemini Developer API pricing documentation fetched 2026-12-31. Final billed USD must be confirmed in Google AI Studio / Google Cloud billing; token metadata is not a billing statement.

## 2. Tokenization & Estimator Components

Static conservative token accounting:
- `media_resolution = "low"`: ~66 tokens/frame; `high`: ~258 tokens/frame.
- Audio: ~32 tokens/second.
- Extraction estimates include prompt tokens, expected output allowance, optional extra-language structural translations, and one-time literal evidence translations.
- Dedicated full-transcript pass uses existing model `gemini-3.8-flash` with low visual sampling (`0.5 FPS`) plus full audio, `transcript-v1` prompt/schema, and output allowance `min(16384, max(4096, ceil(duration × 48)))` tokens to cover speech plus model thinking.
- Transcript translation estimates use a separate text-call allowance based on recording duration and are generated only when a selected target language differs from the detected transcript source language.
- `KnowledgePackage` / `AppPackageView` represent the transcript as an optional separate `transcript` artifact with per-segment timestamps, intelligibility status (`clear`, `partial`, `unintelligible`), source text, and cached translations. Unintelligible segments carry no invented words.

## 3. Production Budget Enforcement (Cloudflare D1)

Production ingestion, transcription, translation, and Live coaching are fail-closed:
- **Per-account starter credit:** `$1.00` by default (`credit_limit_micros = 1,000,000`), stored in D1.
- **Shared demo pool:** `$20.00` default ceiling (`pool_limit_micros = 20,000,000`).
- **Reservation flow:** before paid calls, the Worker atomically reserves conservative estimated micro-USD against both the account and shared pool, enforces Live concurrency limits (`10` global / `1` per account) and admin pause, then settles actual token usage into the usage ledger. Failed operations release or settle conservatively according to whether a provider call was actually made.
- **Paused inference:** the owner can pause/resume paid inference in the Admin dashboard or CLI; public browsing, cached translations, Search/Studio reads, and video-guided practice remain available.
- **Traceability:** D1 `reservations` and `usage_ledger` capture model, token counts, estimated/actual micro-USD, operation note, and timestamps. The Admin dashboard displays estimated spend, active reservations, breakdowns, and user balances.

## 4. Offline / Backfill Budgeting

Offline paid tools (for example `tools/translate_evidence.ts` and `tools/backfill_transcripts.ts`) are fail-closed:
- Require explicit `--authorize-spend-usd > 0` and bounded `--max-requests`.
- Support `--dry-run` with zero API calls and a printed per-package/request estimate.
- Record actual token usage and conservative USD cost in git-ignored local ledgers under `reports/local/` (e.g., `transcript-backfill-ledger.json`).
- Do not store API keys or run logs in Git.

## 5. Current Spend Basis

- D1 shared pool and per-account spend are authoritative for production traffic. As of the 2027-01-02 submission-readiness pass after releasing an erroneous failed-validation reservation: shared pool spent `$0.254968` (`$0.000000` reserved), `owner_cli_service` spent `$0.136291`, and the existing coffee job owner spent `$0.118677`; no active reservations or stranded reserved balances remain.
- Local ledgers are authoritative for offline extraction/backfill runs and are not automatically merged into D1 production spend. The 2027-01-02 demonstration-package transcript backfill ledger records 8 requests totaling `$0.567059` actual estimated cost (including one earlier truncated output attempt that was re-run with a larger output allowance); successful transcriptions/translations are recorded per package in `reports/local/transcript-backfill-ledger.json` (git-ignored).
- Check `docs/deployment-and-rollback.md` for reservation inspection queries and the release verification section for live D1/R2 health checks.
