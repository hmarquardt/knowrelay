# KnowRelay

**Tagline:** Human knowledge. Passed forward.

**Mission:** Preserve and transfer human expertise across generations, languages, and experience levels.

KnowRelay transforms recorded or live demonstrations of human expertise into structured, evidence-backed, interactive, multilingual apprenticeships. It is an Elastic Banana application built for the **Google DeepMind New Year Virtual Hackathon 2027**.

> **Status (Live Production — 2027-01-01):** Deployed to **`https://knowrelay.elasticbanana.com/`** on a dedicated Cloudflare Worker (`knowrelay`) backed by dedicated R2 storage (`knowrelay-media`) serving all three acts' real extracted knowledge packages (still labeled *preliminary, unreviewed*) and attributed WebM videos with HTTP 206 byte-range seeking. Public browsing requires no login. Optional Gemini Live coaching (`gemini-live-1`) is enabled strictly for the owner via constant-time Bearer auth + CSRF/origin checks + `$2.00` spend cap. CFLab Analytics: `as_2AOokX2wx8pDf7Y1r06oEI`. Software license remains pending explicit owner selection.
>
> **License:** Pending explicit owner selection (do not assume a final software license yet).
>
> **Live URL:**
> - Production: `https://knowrelay.elasticbanana.com/`

## The Three-Act Demonstration

1. **Act I — Across generations:** Traditional pottery making in Ghana (`File:Pottery_02.webm`, daSupremo, CC BY-SA 4.0).
2. **Act II — Across languages (Phase 0 spike):** Fruit tree grafting by Prof. Antônio José Pacheco Leão in Brazil (`File:Enxertia_por_garfagem.webm`, Nevinho, CC BY-SA 3.0).
3. **Act III — Across experience levels:** An English-speaking novice attempts a hexagonal origami box with Gemini-assisted interactive coaching (`File:Hexagonal_origami_box_part_1.ogv` and `part_2.ogv`, Slashme, CC BY-SA 3.0).

## Monorepo Layout

```text
knowrelay/
├── packages/knowrelay_core/   # Pydantic v2 models, budget guard, providers, evaluator
├── schemas/                   # Exported JSON Schemas (v1.0.0)
├── tools/                     # CLI utilities (acquire, export_schemas, run_extraction, evaluate, secret_scan)
├── tests/                     # Unit tests
├── media/manifests/           # Machine-readable provenance manifests (raw/derivatives are git-ignored)
├── evaluation/                # Preliminary rubrics & future benchmark specs
├── reports/                   # Sanitized Phase 0 report (reports/local/ is git-ignored)
├── docs/                      # Charter, ADR, competition notes, roadmap, policies
├── app/                       # Phase 2 Evidence Explorer Studio (Vite + TypeScript)
└── worker/                    # Phase 2 Cloudflare Worker API & security header wrapper
```

## Local Setup & Validation

Requires Python 3.10+, `uv`, and `ffmpeg`/`ffprobe` (for media acquisition/inspection).

```sh
uv sync
uv run pytest -v
uv run ruff check packages tools tests
uv run python tools/export_schemas.py --check
uv run python tools/secret_scan.py
```

Dry-run extraction cost estimate (no API call, no spend):

```sh
uv run python tools/run_extraction.py \
  --manifest media/manifests/enxertia_por_garfagem.manifest.json \
  --clip-id representative_clip_01 \
  --dry-run
```

## Documentation

- [Project Charter](docs/charter.md)
- [ADR 0001 — Phase 0 Architecture](docs/adr/0001-phase0-architecture.md)
- [Competition Requirements & Unknowns](docs/competition-requirements.md)
- [Roadmap](docs/roadmap.md)
- [Media Licensing & Attribution Policy](docs/media-licensing-policy.md)
- [Inference Budget Policy](docs/inference-budget-policy.md)
- [Evaluation Strategy](docs/evaluation-strategy.md)
- [Security & Privacy Boundaries](docs/security-and-privacy.md)
- [Deployment & Rollback Plan](docs/deployment-and-rollback.md)
- [Phase 0 Completion Report](reports/phase0-report.md)
- [Phase 1 Completion Report](reports/phase1-report.md)
- [Phase 2 Completion Report](reports/phase2-report.md)
- [Phase 3 Completion Report](reports/phase3-report.md)
- [Origami Part 1 Coaching Unit (Internal Source Review)](docs/origami-coaching-unit.md)
- [Gemini Live API Technical Spike](docs/live-api-spike.md)
- [Live Security & Termination Boundaries](docs/live-security-and-limits.md)
- [Owner Live Test Guide](docs/owner-live-test-guide.md)
- [Origami Part 1 Coverage Audit](docs/origami-coverage-audit.md)
- [Media Hosting Investigation](docs/media-hosting-investigation.md)

## Running the Local Evidence Explorer Studio (Phase 2)

```sh
cd app
npm install
npm run dev   # http://127.0.0.1:4173 (serves git-ignored Phase 1 packages & HTTP 206 local media)
```
