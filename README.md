# KnowRelay

**Tagline:** Human knowledge. Passed forward.

**Mission:** Preserve and transfer human expertise across generations, languages, and experience levels.

KnowRelay transforms recorded demonstrations of human expertise into structured, evidence-backed, interactive, multilingual apprenticeships. It is an Elastic Banana application built for the **Google DeepMind New Year Virtual Hackathon 2027**.

> **Status (Live Production — 2027-01-02):** Deployed to **`https://knowrelay.elasticbanana.com/`** on a dedicated Cloudflare Worker (`knowrelay`) backed by D1 (`knowrelay-db`) and R2 (`knowrelay-media`). The public library serves the core demonstration packages (still labeled *preliminary, unreviewed*) with HTTP 206 byte-range media, synchronized **Procedure**, **Full Transcript**, **Beyond the Transcript**, **Claims**, **Evidence**, **Glossary**, and **Uncertainty** views. Public browsing requires no login. Google sign-in unlocks private uploads, personal libraries, synced progress, and budgeted Gemini Live coaching. CFLab Analytics: `as_2AOokX2wx8pDf7Y1r06oEI`. Software license remains pending explicit owner selection.
>
> **License:** Pending explicit owner selection (do not assume a final software license yet).
>
> **Live URL:** `https://knowrelay.elasticbanana.com/`

## Current Production Capabilities

- **Three-act public demonstration:** Pottery (Ghana, no confirmed spoken language), fruit-tree grafting (Brazil, Portuguese ↔ English), and hexagonal origami box (English, multi-video source).
- **Create a knowledge package:** Google sign-in, SHA-256 provenance, resumable multipart upload to R2, Gemini Files API transfer, upward-bounded cost estimate, explicit review, private save by default, optional publication with attribution confirmation.
- **Video preparation:** Original-quality upload is the default. Optional single-threaded FFmpeg WebAssembly presets (`optimize` up to 1080p and `smaller` up to 720p) run locally in a browser worker; local compression can be slow on mobile devices and the original is recommended if compression increases file size.
- **Dedicated full transcript:** A separate `gemini-3.8-flash` transcription pass produces a timestamped transcript artifact. It preserves all audible commentary, marks unintelligible speech honestly, and supports cached target-language translations.
- **Procedural extraction:** Domain-independent multimodal extraction produces versioned packages with strict `MM:SS` timestamp validation, quarantined malformed evidence, epistemic claim labels, uncertainties, conflicts, glossary terms, and persisted evidence translations.
- **Evidence Explorer Studio:** Synchronized video playback with synchronized full transcript, procedural steps, claims, evidence cards, glossary, and uncertainty views. Auto-follow is optional.
- **Beyond the Transcript:** Deterministic detection of video-dependent visual/tacit moments (hand placement, tool use, spatial alignment, inspection, deictic speech) with honest “why video matters” explanations.
- **Practice & optional Live coaching:** Video-guided practice is public and needs no account. Google sign-in unlocks optional bounded Gemini Live sessions with advisory observations and ephemeral credentials; learners always confirm completion.
- **Budget-metered inference:** D1 micro-USD reservations enforce per-account credits and a shared demo pool for extraction, dedicated transcription, transcript translation, evidence translation, and Live sessions. Fail-closed pausing is available to the administrator.
- **Operations:** Owner-only admin dashboard, usage ledger, shared-pool controls, inference pause switch, D1 migrations, and canonical production deploy/verify script.

## Known Limitations

- All AI extractions, transcripts, and translations remain **preliminary and unreviewed** until bilingual/domain experts verify them.
- Timeline windows and transcript segment boundaries are approximate, not frame-exact guarantees.
- A local browser FFmpeg pass depends on device CPU/battery; a scaled implementation would upload directly to object storage and transcode asynchronously server-side.
- Automated cost figures are conservative local token-rate estimates; final billed USD must be confirmed in Google AI Studio / Google Cloud billing.
- Software license selection and repository visibility remain owner decisions.
- Core demonstration packages were transcribed during the submission-readiness pass; newer uploads generate their transcript artifact during ingestion. Older packages without a transcript remain compatible and show an explanatory notice.
- Live coaching is advisory only and is not a safety certification or human expert review.

## Repository Layout

```text
knowrelay/
├── packages/knowrelay_core/   # Pydantic v2 models, budget guard, providers, evaluator
├── packages/knowrelay_types/  # Portable TypeScript contract declarations
├── schemas/                   # Exported JSON Schemas (knowledge package, app contract, etc.)
├── tools/                     # CLI utilities: extraction, evaluation, translation/transcript backfill, deploy, verification
├── tests/                     # Python unit tests
├── media/manifests/           # Machine-readable attribution/license manifests (media binaries git-ignored)
├── evaluation/                # Preliminary rubrics and reference fixtures
├── reports/                   # Sanitized reports; local reports/ledgers under reports/local/ are git-ignored
├── docs/                      # Architecture, deployment, budget, security, and submission-readiness docs
├── app/                       # Vite + TypeScript public Studio, Library, Practice, Create, Admin pages
└── worker/                    # Cloudflare Worker API, static assets wrapper, D1/R2 bindings, ingestion/transcription pipeline
```

## Local Setup & Validation

Requires Python 3.10+, `uv`, Node.js, and `ffmpeg`/`ffprobe` for media inspection.

```sh
uv sync
uv run pytest -v
uv run ruff check packages tools tests
uv run python tools/export_schemas.py --check
uv run python tools/secret_scan.py

npm --prefix app ci --ignore-scripts
npm --prefix app run typecheck
npm --prefix app run build
npm --prefix app test

app/node_modules/.bin/tsc -p worker/tsconfig.json
npm --prefix worker test
```

Dry-run extraction cost estimate (no API call, no spend):

```sh
uv run python tools/run_extraction.py \
  --manifest media/manifests/enxertia_por_garfagem.manifest.json \
  --clip-id representative_clip_01 \
  --dry-run
```

Dry-run full-transcript backfill (no API call, no spend):

```sh
node tools/backfill_transcripts.ts --dry-run \
  --authorize-spend-usd 1.20 --max-requests 10 \
  --media-dir /path/to/media
```

## Documentation

- [Deployment, Verification & Rollback](docs/deployment-and-rollback.md)
- [Inference Budget & Cost Policy](docs/inference-budget-policy.md)
- [Security, Privacy & Repository Boundaries](docs/security-and-privacy.md)
- [Submission-Readiness Checklist](docs/submission-readiness-checklist.md)
- [Project Charter](docs/charter.md)
- [ADR 0001 — Phase 0 Architecture](docs/adr/0001-phase0-architecture.md)
- [Competition Requirements & Unknowns](docs/competition-requirements.md)
- [Roadmap](docs/roadmap.md)
- [Media Licensing & Attribution Policy](docs/media-licensing-policy.md)
- [Evaluation Strategy](docs/evaluation-strategy.md)
- [Phase 0 Completion Report](reports/phase0-report.md)
- [Phase 1 Completion Report](reports/phase1-report.md)
- [Phase 2 Completion Report](reports/phase2-report.md)
- [Phase 3 Completion Report](reports/phase3-report.md)
- [Origami Part 1 Coaching Unit (Internal Source Review)](docs/origami-coaching-unit.md)
- [Gemini Live API Technical Spike](docs/live-api-spike.md)
- [Live Security & Termination Boundaries](docs/live-security-and-limits.md)
- [Owner Live Coaching Test Guide](docs/owner-live-test-guide.md)
- [Origami Part 1 Coverage Audit](docs/origami-coverage-audit.md)
- [Media Hosting Investigation](docs/media-hosting-investigation.md)

## Running the Local Studio

```sh
cd app
npm install
npm run dev   # http://127.0.0.1:4173 (serves local packages and local media)
```

## Production Deployment

Deployments are gated and must use the canonical release script after validation:

```sh
node tools/deploy_production.mjs --deploy --break-glass "$(git rev-parse HEAD)"
```

See [Deployment, Verification & Rollback](docs/deployment-and-rollback.md) for the full runbook, runtime verification, and rollback process.
