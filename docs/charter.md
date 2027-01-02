# KnowRelay — Project Charter

## 1. Mission & Identity

- **Project:** KnowRelay
- **Tagline:** Human knowledge. Passed forward.
- **Mission:** Preserve and transfer human expertise across generations, languages, and experience levels.
- **Product vision:** Transform recorded or live demonstrations of human expertise into structured, evidence-backed, interactive, multilingual apprenticeships.
- **Owner:** Hank Marquardt
- **Brand:** Elastic Banana
- **Repository:** `hmarquardt/knowrelay` (single monorepo; default branch `main`; currently **PUBLIC**)
- **Production URL (live):** `https://knowrelay.elasticbanana.com` (dedicated Worker `knowrelay`; no separate preview environment)
- **Operational docs:** see `README.md` and `docs/deployment-and-rollback.md` for the current implemented system.
- **Hackathon deadline:** January 11, 2027, 1:59 AM Central
- **Internal completion target:** January 10, 2027, noon Central

KnowRelay is explicitly **not** a generic chatbot, video summarizer, or automatic tutorial generator. Its distinguishing capability is the extraction, preservation, and interactive transfer of **procedural knowledge** with traceable evidence, explicit uncertainty, and cultural/creator provenance.

## 2. The Three-Act Demonstration

1. **Act I — Across generations:** Traditional pottery making in Ghana (`File:Pottery_02.webm`, daSupremo, CC BY-SA 4.0). Demonstrates extraction and preservation of procedural knowledge from an archival recording.
2. **Act II — Across languages (Phase 0 spike):** Fruit tree grafting demonstrated by Prof. Antônio José Pacheco Leão in Brazil (`File:Enxertia_por_garfagem.webm`, Nevinho, CC BY-SA 3.0). Demonstrates Portuguese-to-English extraction, technical terminology preservation, and evidence-linked explanations on a shared procedural node graph.
3. **Act III — Across experience levels:** An English-speaking novice (the owner, without prior training) attempts a hexagonal origami box with Gemini-assisted interactive coaching (`File:Hexagonal_origami_box_part_1.ogv` and `part_2.ogv`, Slashme, CC BY-SA 3.0). No fabricated footage, learner outcomes, or expert participation.

## 3. Product & Visual Direction

KnowRelay should feel like a modern **knowledge-preservation studio**, not a conventional LMS:

- Deep forest-teal and ink tones
- Warm parchment / ivory surfaces
- Copper and amber accents
- Restrained geometric relay / handoff mark
- Human-centered documentary framing
- Accessible, clear typography (`clamp()` hierarchy, `>= 16px` body)

No substantial frontend UI is built during Phase 0.

## 4. Mandatory Elastic Banana Web Project Standard (`WPS-01`–`WPS-28`)

KnowRelay adopts the canonical Elastic Banana standard (`hmarquardt/elasticbanana`, `skills/web-project-standard/SKILL.md` and `release-checklist.json`) from inception.

**Declared project profiles:** `all_web`, `public_web`, `cloudflare_worker`, `interactive_ui`, `async_or_dynamic_app`, `authenticated_app` (for gated inference/review endpoints), `shared_infra_touchpoint` (CFLab Analytics site registration in Phase 6 only, after explicit owner authorization).

Key commitments from inception:

- **Branding & favicon (`WPS-01`, `WPS-02`):** Custom geometric relay mark, `theme-color`/`color-scheme`, and minimal percent-encoded inline SVG data URI favicon on every HTML document including `404`.
- **Portfolio analytics & UTM (`WPS-03`, `WPS-04`):** Existing CFLab Analytics (`https://analytics.aismallbizguru.com`) with an authorized `as_...` Site ID, cookieless `sessionStorage` sessions, DNT + GPC opt-out, inert on `localhost`/`*.workers.dev`/`404`, and clean 5-key UTM forwarding without polluting canonical URLs. Zero Google Analytics or unauthorized trackers.
- **Social cards & metadata (`WPS-05`–`WPS-11`):** Deterministic `1200×630` raster PNG social preview card with absolute `https://` URLs, full Open Graph + X Card (`summary_large_image`), clean canonical URLs, unique titles/descriptions, `/robots.txt`, `/sitemap.xml`, and `noindex` on preview/`404`/utility routes.
- **UX & WCAG AA (`WPS-12`–`WPS-18`):** 0px horizontal overflow across `320`–`1440px`, single `<h1>`, `clamp()` hierarchy, WCAG AA contrast across all surfaces and forced `:hover`/`:active`/`:focus-visible` states, `>= 44px` primary interaction targets, and honest loading/empty/error/`404` states.
- **Security, isolation & release (`WPS-19`–`WPS-28`):** Strict CSP/security headers (camera/microphone restricted solely to Act III live coaching), zero secrets or private registry files in Git/`dist/`, authenticated & rate-limited inference APIs, independent app resources, gated CI deployment (`CLOUDFLARE_DEPLOY_ENABLED=false` default), `/version.json` commit-SHA smoke tests, documented rollback, and honest operational docs.

## 5. Pending Owner Decisions

1. **Software license selection** (currently `null` on GitHub).
2. **Repository visibility** (currently `PUBLIC`; keep or adjust).
3. **Phase 0C–0E inference budget authorization** (recommended cumulative ceiling: `$2.00`) and local `GEMINI_API_KEY` provisioning.
4. **Media hosting/distribution posture** for CC BY-SA 3.0/4.0 videos and clips.
