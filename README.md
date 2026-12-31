# KnowRelay

**Tagline:** Human knowledge. Passed forward.

**Mission:** Preserve and transfer human expertise across generations, languages, and experience levels.

KnowRelay transforms recorded or live demonstrations of human expertise into structured, evidence-backed, interactive, multilingual apprenticeships. It is an Elastic Banana application built for the **Google DeepMind New Year Virtual Hackathon 2027**.

> **Status (Phase 1 on branch `phase1/generalized-engine` — 2026-12-31):** Generalized multimodal knowledge engine (`v1.1.0` schema, strict `MM:SS` timestamp parser with quarantine, overlapping segmentation & multi-video assembly, domain-independent prompts, atomic claims, separated evaluation metrics, and portable Phase 2 app contract) completed across all three acts (`enxertia_por_garfagem`, `pottery_02`, and `hexagonal_origami_box` Parts 1 & 2). Phase 1 conservative spend: `$1.1327` (`$0.4173` Dec 31 active rate) of `$5.00` ceiling. Awaiting owner review before merge to `main` or Phase 2. No production deployment, Cloudflare provisioning, DNS change, or analytics registration has occurred.
>
> **License:** Pending explicit owner selection (do not assume a final software license yet).
>
> **URLs (proposed, not yet provisioned):**
> - Production: `https://knowrelay.elasticbanana.com`
> - Preview: `https://knowrelay-preview.hmarquardt.workers.dev`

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
├── app/                       # Deferred Phase 2+ Vite + TypeScript frontend
└── worker/                    # Deferred Phase 2+ Cloudflare Worker API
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
