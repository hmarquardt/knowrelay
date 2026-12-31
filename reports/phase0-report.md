# KnowRelay — Phase 0 Completion Receipt

- **Date:** 2026-12-31
- **Status:** **Partial Completion (Foundation, Media Acquisition & Direct Inspection Complete; Live Phase 0C–0E Inference Blocked on Credentials & Budget Authorization)**
- **Cumulative Paid Inference Spend:** **`$0.00 USD`** (0 requests sent)

---

## 1. Repository and Git Status

- **Local path:** `/Users/hmarquardt/knowrelay`
- **Branch:** `main` (0 commits; uncommitted local files awaiting owner review)
- **Remote configured locally:** `origin -> git@github.com:hmarquardt/knowrelay.git` (not pushed)
- **GitHub repository:** `https://github.com/hmarquardt/knowrelay` (`PUBLIC`, empty, `licenseInfo: null`)
- **Unchanged boundaries:** Repository visibility, software license, Cloudflare/DNS, CFLab Analytics, sibling repos (`elasticbanana`), and social channels were **not** modified.

## 2. Files Created

- **Root & CI:** `.gitignore`, `.env.example`, `pyproject.toml`, `uv.lock`, `README.md`, `AGENTS.md`, `.github/workflows/validate.yml`
- **Core package:** `packages/knowrelay_core/{__init__.py,models.py,manifest.py,budget.py,providers.py,evaluation.py}`
- **JSON Schemas (Draft 2020-12):** `schemas/{knowledge-package,media-manifest,evaluation-report}.v1.schema.json`
- **Tools:** `tools/{export_schemas.py,acquire_media.py,run_extraction.py,evaluate_package.py,secret_scan.py}`
- **Manifests & Rubrics:** `media/manifests/{enxertia_por_garfagem,planned-assets}.manifest.json`, `evaluation/{README.md,phase0_grafting_rubric.json}`
- **Docs:** `docs/{charter.md,competition-requirements.md,roadmap.md,media-licensing-policy.md,inference-budget-policy.md,evaluation-strategy.md,security-and-privacy.md,deployment-and-rollback.md}`, `docs/adr/0001-phase0-architecture.md`
- **Placeholder directories:** `app/README.md`, `worker/README.md`, `reports/README.md`
- **Tests:** `tests/{test_knowledge_schema.py,test_budget_and_providers.py,test_media_manifest.py,test_evaluation.py,test_secret_scan.py}`
- **Git-ignored local media (verified excluded by `.gitignore`):** `media/raw/enxertia_por_garfagem.webm`, `media/derivatives/enxertia_por_garfagem/contact_sheet_10s.png`, `media/derivatives/enxertia_por_garfagem/representative_clip_01.webm`

## 3. Architecture Decisions and Rationale

See `docs/adr/0001-phase0-architecture.md`:
- Deterministic Python (`uv`, Pydantic v2, JSON Schema Draft 2020-12, `ffmpeg`/`ffprobe`) wraps narrow AI inference calls.
- Single versioned `KnowledgePackage` (`1.0.0`) with **shared stable node IDs across languages** — source text and translations sit side by side on each node (`LocalizedText`) rather than duplicating the graph.
- Strict epistemic typing (`observed_action`, `spoken_instruction`, `model_inference`, `independently_verified_fact` requiring `verification_source`).
- Direct Gemini API (`google-genai` SDK, Files API, structured JSON output) as preferred provider; OpenRouter stubbed as optional dev comparison only.
- Fail-closed `BudgetGuard` (`$0.00` default ceiling) with local JSON spending ledger in git-ignored `reports/local/`.
- Elastic Banana `WPS-01`–`WPS-28` compliance planned from inception for deferred `app/` (Vite + TS) and `worker/` (Cloudflare Workers).

## 4. Competition Requirements and Remaining Uncertainties

See `docs/competition-requirements.md`:
- **Publicly verified:** "Build the future with the Gemini API: New Year Virtual Hackathon" (Google DeepMind via Cerebral Valley, $50,000 USD prize pool); charter deadlines Jan 11, 2027 1:59 AM Central (competition) and Jan 10, 2027 noon Central (internal target).
- **Unverified (participant-gated; not invented):** Exact judging rubric weights, OpenRouter vs direct Gemini API eligibility, exact pre-existing code cutoff rules, CC BY-SA archival media rules, demo video length / live URL requirements, geographic/tax terms, and any hackathon API credit grants.

## 5. Media Provenance and Inspection Findings

- **Source:** `https://commons.wikimedia.org/wiki/File:Enxertia_por_garfagem.webm`
- **Creator / License:** Uploader `Nevinho` (Own work, 2012-11-25), **CC BY-SA 3.0** (`https://creativecommons.org/licenses/by-sa/3.0`).
- **Verified hashes:**
  - Upstream SHA-1: `763f9391afe66e50dfa4bde62adc56fa4e0490c4` (**matches local file**)
  - Local SHA-256: `56d08197027baf52db0513633a587ca57260d0f4573f9bf1c06352b823c87f30`
- **Technical specs (`ffprobe`):** `matroska,webm`, `248.815s`, `27,360,853` bytes, VP8 `960×540` @ `29.97` fps, Vorbis stereo `44100 Hz`.
- **Direct inspection findings (inline frames + audio verified on `187000–248815 ms`):**
  - **Spoken language confirmed:** Brazilian Portuguese (`pt-BR`), outdoor instructional speech with brief student questions/comments.
  - **Framing caveat:** Portrait phone video is **pillarboxed inside a `960×540` 16:9 frame**, reducing horizontal pixel detail on plant stems.
  - **Observed sequence (`03:06–04:08`):** Transition from *fenda vazia* → title card **`Inglês simples`** → angled rootstock cut & scion mating (`03:12–03:17`) → yield/take-rate rationale (`03:20–03:23`) → wrapping with *fitilho* & bark-alignment rule for sap transfer (`03:24–03:33`) → student fragility question & instructor rebuttal (`03:34–03:43`) → clear *saquinho de dindin* moisture cover with tip-clearance warning (`03:45–03:53`) → closing green credit card (`03:56–04:06`: *Colégio Agrícola / Campus Planaltina / Disciplina: Fruticultura / Segundo semestre de 2012 / Turma APA3 / Prof. Antônio José Pacheco Leão*).
  - **Inspection transparency note:** Earlier `read_file` windows (`0–187000 ms`) were omitted as unavailable by the CLI harness; only `187000–248815 ms` is recorded as directly observed inline in `media/manifests/enxertia_por_garfagem.manifest.json`.
  - **Representative local derivative:** `media/derivatives/enxertia_por_garfagem/representative_clip_01.webm` (`187000–236000 ms`, `49.015s`, `4,176,371` bytes, SHA-256 `28f6b52f4120eada4925de8960947808c920d62d4ff6a982e574439dc5a6ce22`, **git-ignored**).
- **Planned / future assets (`media/manifests/planned-assets.manifest.json`):** Act I `Pottery_02.webm` (CC BY-SA 4.0), Act III `Hexagonal_origami_box_part_1.ogv` & `part_2.ogv` (CC BY-SA 3.0), 3 crochet videos (CC BY 4.0 — **note:** `How_to_crochet_3_sc_into_ch.webm` includes third-party music *Imagefilm 048 © Sascha Ende*, CC BY 4.0), and Wikibooks `Introduction_to_Crochet/Stitches` (CC BY-SA 4.0).

## 6. Gemini API Capability and Credential Readiness

- **Verified official docs (`ai.google.dev`, 2026-12-31):** Native `video/webm` via Files API (>20 MB, up to 2 GB); static 1 FPS = ~66 tok/frame (`low`) or ~258 tok/frame (`high`) + ~32 audio tok/s; newer models (`gemini-3.8-flash`, `gemini-3.5-flash-lite`, `gemini-4-neon`, `gemini-4-carbon`) support agentic/auto video understanding; live models for Act III: `gemini-3.8-live`, `gemini-4-live`.
- **Credential availability (never values):**
  - `GEMINI_API_KEY`: **UNAVAILABLE** (`~/.zshrc` line 89 executes `cat ~/.config/nvim/.gemini_api_key`, which is missing/empty; not in env, `~/.config/secrets/*.env`, or macOS Keychain).
  - `OPENROUTER_API_KEY`: **UNAVAILABLE**.

## 7. Model IDs, Inference Usage, Dry-Run Estimates, and Cumulative Spending

- **Actual Phase 0 requests sent:** `0`
- **Actual cumulative spend:** **`$0.00 USD`** (blocked pending credentials + owner budget authorization)
- **Conservative dry-run estimates (official Jan 1, 2027 standard rates, static 1 FPS baseline, 3,000 prompt + 8,000 est. output tokens):**

| Target | Model | Res | Est. Input Tok | Est. Output Tok | Est. Total USD | Fits `$2.00`? |
| --- | --- | --- | ---: | ---: | ---: | --- |
| `representative_clip_01` (`49.015s`) | `gemini-3.8-flash` | `high` | 17,469 | 8,000 | **`$0.0862`** | Yes |
| Full video (`248.815s`) | `gemini-3.8-flash` | `high` | 75,205 | 8,000 | **`$0.1728`** | Yes |
| Full video (`248.815s`) | `gemini-3.5-flash-lite` | `low` | 27,397 | 8,000 | **`$0.0282`** | Yes |

*(Note: `gemini-3.8-flash` intro rate of `$0.75/$3.75` expires 2026-12-31; Jan 1, 2027 standard rate of `$1.50/$7.50` is used conservatively.)*

## 8. Extraction Examples and Evaluation Results

- **Live Gemini extraction (Phase 0C/0D/0E):** **NOT RUN** (no fabricated or simulated outputs).
- **Synthetic schema verification only:** `tests/test_knowledge_schema.py` and `tests/test_evaluation.py` validate Pydantic v2 models, JSON Schema Draft 2020-12 parity, shared `pt-BR`/`en` node IDs, DAG cycle rejection, timestamp bounds, `verification_source` requirement, `unreviewed` expert-resolution lock, and `preliminary_unverified` labeling.

## 9. Tests Executed and Actual Outcomes

- `uv run ruff check packages tools tests`: **PASS** (`All checks passed!`)
- `uv run pytest -v`: **PASS** (`18 passed in 0.44s`)
- `uv run python tools/export_schemas.py --check`: **PASS** (`All 3 JSON Schemas match Pydantic models.`)
- `uv run python tools/run_extraction.py --manifest ... --clip-id representative_clip_01` (no `--dry-run`, no authorization): **PASS (fail-closed)** — printed `BLOCKED: Paid inference blocked: authorized_ceiling_usd is <= 0.00.` and exited with code `2`.
- `git check-ignore -v` on `media/raw/` and `media/derivatives/`: **PASS** (all 3 binary/derivative files ignored).
- `uv run python tools/secret_scan.py`: **PASS** (re-run after report generation).

## 10. Technical Risks and Outstanding Decisions

- **Risks:** (1) Pillarboxed portrait video reduces effective stem resolution; (2) fast blade cuts & finger occlusion challenge 1 FPS sampling; (3) overlapping outdoor student speech; (4) `google-genai` structured output may prefer a flat list DTO over `dict[str, TranslationEntry]` if nested map decoding hits schema limits; (5) `.ogv` files in Act III may require transcoding to WebM/MP4 before Files API upload; (6) `gemini-3.8-flash` standard pricing doubles on Jan 1, 2027.
- **Decisions needed from owner:**
  1. Provision `GEMINI_API_KEY` locally (git-ignored `.env` or `~/.config/secrets/*.env` / restore `~/.config/nvim/.gemini_api_key`).
  2. Authorize cumulative Phase 0C–0E spending ceiling (recommended: **`$2.00 USD`**).
  3. Approve initial commit & push to `hmarquardt/knowrelay`.
  4. Choose a final software license (currently unset on GitHub).
  5. Confirm repository visibility (`PUBLIC`) and ShareAlike media-hosting posture.
  6. Retrieve official participant-gated hackathon rules PDF to resolve items in `docs/competition-requirements.md`.

## 11. Recommended Phase 1 Scope (Once Unblocked)

1. Run authorized live Phase 0C/0D/0E spike: `representative_clip_01` first (`~$0.09`), inspect output rigorously against the actual clip, then full video (`~$0.17`) if accurate and within budget.
2. Adjust wire DTO / FPS / resolution settings based on real extraction findings (no guessing before observing real Gemini output).
3. Acquire and directly inspect Act I (`Pottery_02.webm`) and Act III (`Hexagonal_origami_box_part_1/2.ogv`, transcoding `.ogv` → `.webm` if needed).
4. Generate verified, schema-valid initial `KnowledgePackage` JSONs for all three acts with honest `preliminary_unverified` status.

## 12. Proposed Commit Summary (Awaiting Owner Approval)

- **Proposed commit message:** `Phase 0: project foundation, knowledge schema v1.0.0, Act II media manifest, budget guard, and evaluation harness`
- **Action held:** No `git commit`, no `git push`, no paid inference, no Cloudflare/CFLab/DNS changes.
