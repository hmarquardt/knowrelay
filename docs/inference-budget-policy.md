# Inference Budget & Cost Policy

## 1. Verified Gemini API Pricing (Fetched 2026-12-31 from `ai.google.dev/gemini-api/docs/pricing`)

| Model ID | Paid Input (per 1M tok) | Paid Output (incl. thinking) | Free Tier? | Agentic Video? | Notes |
| --- | --- | --- | --- | --- | --- |
| `gemini-3.8-flash` | `$0.75` through 2026-12-31; **`$1.50` starting 2027-01-01** | `$3.75` through 2026-12-31; **`$7.50` starting 2027-01-01** | Yes* | Yes | Recommended Phase 0/1 default. Conservative Jan 1, 2027 rate used in estimator. |
| `gemini-3.5-flash-lite` | `$0.30` | `$2.50` | Yes* | Yes | Lowest-cost option for high-volume or translation passes. |
| `gemini-3.1-pro-preview` | `$2.00` (<=200k prompt) | `$12.00` (<=200k prompt) | No | No | Higher bracket above 200k tokens. |
| `gemini-4-neon` | `$3.00` | `$15.00` | No | Yes | Paid tier only. |
| `gemini-4-carbon` | `$4.00` | `$20.00` | No | Yes | Paid tier only. |

*\*Free tier caveat: Per official Google API terms, Free-tier requests may be used by Google to improve products. For public CC BY-SA archival demos this may be acceptable, but never send private/sensitive recordings on Free tier.*

**Live models (Phase 3 Act III):** `gemini-3.8-live` and `gemini-4-live` (pricing varies by text/audio/video stream; estimate separately before enabling Phase 3 live sessions).

## 2. Official Video Tokenization Baseline (`ai.google.dev/gemini-api/docs/video-understanding`)

Static 1 FPS baseline:
- `media_resolution = "low"`: ~66 tokens/frame + ~32 audio tokens/sec (~100 tokens/sec)
- `media_resolution = "high"` (default): ~258 tokens/frame + ~32 audio tokens/sec (~300 tokens/sec)
- Files > 20 MB must be uploaded via the **Files API** (`client.files.upload`), up to 2 GB.

*(Agentic/auto video processing on newer Gemini models can significantly reduce input tokens on long videos; our estimator intentionally uses the conservative static 1 FPS formula so projections do not understate cost.)*

## 3. Recommended Phase 0 Spending Ceiling

- **Recommended cumulative Phase 0 ceiling:** **`$2.00 USD`**
- **Default fail-closed code setting:** **`$0.00 USD`** (blocks all paid calls until explicit owner authorization via `--authorize-spend-usd`).
- **Bounded requests:** Default `--max-requests 3` per CLI run.
- **Ledger:** All live runs record exact token usage, thinking tokens, and computed USD cost in git-ignored `reports/local/budget-ledger.json`.

*(See `reports/phase0-report.md` Section 7 for exact `--dry-run` cost estimates computed from the acquired Brazilian grafting video and its representative clip.)*

## 4. Phase 0 Status

**Authorized spending ceiling:** `$2.00 USD` (cumulative hard cap, `BudgetGuard`-enforced).
- **Live requests executed:** `3` (`gemini-3.8-flash`, `0` retries, `0` failed requests).
- **Cumulative conservative estimated spend (Jan 1, 2027 rate):** **`$0.450420 USD`**.
- **Cumulative active-rate estimated spend (Dec 31, 2026 rate):** **`$0.225210 USD`**.
- **Billing confirmation note:** Gemini API `usage_metadata` confirms token counts only; confirm actual billed USD in Google AI Studio / Cloud Billing console.
