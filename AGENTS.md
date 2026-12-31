# KnowRelay — Agent & Engineering Instructions

Read this file before modifying, testing, or proposing releases in `hmarquardt/knowrelay`.

## 1. Mandatory Elastic Banana Web Project Standard

KnowRelay is an Elastic Banana web application. All web UI, Worker API, metadata, analytics, accessibility, security, and release work **must** conform to the canonical standard in private `hmarquardt/elasticbanana`:

- `skills/web-project-standard/SKILL.md` (`WPS-01`–`WPS-28`)
- `skills/web-project-standard/release-checklist.json`
- `skills/web-project-standard/references/prompt-spec-snippet.md`
- `skills/publish-where-it-belongs/SKILL.md` (for publishing coordination)

**Never copy** `publishing-registry.json`, private skills, or private Elastic Banana operational config into this public repository or any built `dist/` bundle.

## 2. Public Repository & Credential Boundaries

- `hmarquardt/knowrelay` is currently **public**. Never commit API keys, `.env`, `.dev.vars`, private research notes, raw conversation transcripts, Cloudflare account IDs, or private operational configs.
- Local credentials live in git-ignored `.env` / `.dev.vars` or `~/.config/secrets/*.env` (mode `0600`). Only `.env.example` (placeholders) may be committed.
- Never print, log, or inspect credential values. Report availability only.
- Run `uv run python tools/secret_scan.py` before proposing any commit or push.

## 3. Media & Ethics Boundaries

- Do **not** commit raw source videos or derived media binaries (`media/raw/`, `media/derivatives/`, `media/clips/`, `media/frames/`, `*.webm`, `*.ogv`, `*.mp4`, etc.) until their distribution/ShareAlike requirements are reviewed and approved.
- Preserve creator attribution, source URLs, exact license versions, and cultural context in `media/manifests/`.
- Never fabricate expert quotations, impersonate creators, clone voices, or fabricate learner outcomes.
- Distinguish `observed_action`, `spoken_instruction`, `model_inference`, and `independently_verified_fact` in every knowledge package. Unresolved expert questions stay unresolved until legitimately verified.

## 4. Inference Budget & Provider Rules

- Paid inference is **fail-closed**: `BudgetGuard` requires an explicit positive spending ceiling (`--authorize-spend-usd`) and bounded `--max-requests`.
- Before any paid API run, present a dry-run cost estimate and obtain owner authorization.
- Use direct Gemini API (`gemini-*` models) as the primary hackathon provider. Do not silently substitute unrelated model families. OpenRouter is optional for development comparison only, subject to competition eligibility verification.

## 5. Infrastructure, Git, and Anti-Fabrication Rules

- Work exclusively inside `~/knowrelay`. Do not modify sibling repositories or shared Elastic Banana infrastructure (CFLab, BananaGate, LabBox, Cloudflare DNS/Registrar, Route 53) without explicit owner authorization.
- Do not change repository visibility, choose a final software license, push to `origin`, provision Cloudflare resources, register analytics, or deploy to production without explicit owner approval.
- Never claim a test, extraction, evaluation, or verification passed if it was skipped, blocked, or failed. Mark unverified evaluations honestly as `preliminary_unverified`.

## 6. Standard Validation Commands

```sh
uv run pytest -v
uv run ruff check packages tools tests
uv run python tools/export_schemas.py --check
uv run python tools/secret_scan.py
```
