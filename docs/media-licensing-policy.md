# Media Licensing, Attribution & Ethics Policy

## 1. Core Principles

- Verify source URL, creator, exact license version, and hash directly from authoritative source metadata before acquisition.
- **Inspect actual footage** — description pages do not capture on-screen credit cards, third-party music, bystanders, framing/resolution limits, or spoken language nuances.
- **Copyright license ≠ consent for impersonation:** CC BY / CC BY-SA licenses permit specified reuse with attribution/ShareAlike, **not** voice cloning, deepfake impersonation, fabricated quotations, or simulated participation. Preserve cultural and educational context.
- **Git hygiene:** Do **not** commit raw videos or derived media binaries (`media/raw/`, `media/derivatives/`, `media/clips/`, `media/frames/`, `*.webm`, `*.ogv`, `*.mp4`, etc.) until ShareAlike and redistribution requirements are formally reviewed.

## 2. Verified Source Assets Inventory (Metadata via Wikimedia Commons API, 2026-12-31)

| Act / Use | File | Creator / Uploader | License | Size / Specs | Status | Special Rights Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **Act I** | `File:Pottery_02.webm` | daSupremo | CC BY-SA 4.0 | 235.3 MB, 1920×1080, 511.2s, `video/webm` | **Acquired, inspected & hosted in R2** | Cultural context: older woman making clay pots in Northern Region, Ghana. Hosted as `media/pottery_02.webm` with attribution; extraction remains preliminary/unreviewed. See `media/manifests/pottery_02.manifest.json`. |
| **Act II (Phase 0)** | `File:Enxertia_por_garfagem.webm` | Nevinho (Own work) | CC BY-SA 3.0 | 27.36 MB, 960×540, 248.815s, `video/webm` | **Acquired, inspected & hosted in R2** | Local SHA-1 matches upstream (`763f9391...`). Direct inspection shows opening/closing cards, IFB Campus Planaltina context, Prof. Antônio José Pacheco Leão, and background students/bystanders. Hosted as `media/enxertia_por_garfagem.webm`. See `media/manifests/enxertia_por_garfagem.manifest.json`. |
| **Act III** | `File:Hexagonal_origami_box_part_1.ogv` | Slashme | CC BY-SA 3.0 | 187.6 MB, 1920×1080, 715.4s, `application/ogg` | **Acquired, inspected & source-aligned WebM hosted in R2** | Source-aligned (`offset=0`) VP9/Opus transcode `media/hexagonal_origami_box_part_1.webm` for browser playback; modification/license note rendered with media. See `media/manifests/hexagonal_origami_box_part_1.manifest.json`. |
| **Act III** | `File:Hexagonal_origami_box_part_2.ogv` | Slashme | CC BY-SA 3.0 | 344.6 MB, 1920×1080, 677.24s, `application/ogg` | **Acquired, inspected & source-aligned WebM hosted in R2** | Source-aligned (`offset=0`) VP9/Opus transcode `media/hexagonal_origami_box_part_2.webm` for browser playback; modification/license note rendered with media. See `media/manifests/hexagonal_origami_box_part_2.manifest.json`. |
| **Future Eval** | `File:How_to_crochet_1_the_chain.webm` | Bastique | CC BY 4.0 | 53.6 MB, 1920×1080, 67.38s, `video/webm` | Candidate (metadata only) | Description states soundless video. Verify on acquisition. |
| **Future Eval** | `File:How_to_crochet_sl_st_turning_into_ch.webm` | Bastique | CC BY 4.0 | 52.3 MB, 1920×1080, 66.84s, `video/webm` | Candidate (metadata only) | Not yet downloaded/inspected. |
| **Future Eval** | `File:How_to_crochet_3_sc_into_ch.webm` | Cary Bass-Deschênes (Bastique) | CC BY 4.0 | 82.9 MB, 1920×1080, 103.65s, `video/webm` | Candidate (metadata only) | **Contains third-party audio:** `Imagefilm 048 © Sascha Ende` (CC BY 4.0, filmmusic.io). Must attribute both video creator and music composer if reused. |
| **Future Eval** | Wikibooks `Introduction_to_Crochet/Stitches` | Wikibooks contributors | CC BY-SA 4.0 | Text (5,958 bytes, rev 4520660) | Candidate (metadata only) | Held-out written ground-truth reference candidate for video-only benchmark. |

## 3. ShareAlike (CC BY-SA 3.0 / 4.0) Considerations

- **Structured metadata & analytical summaries:** Descriptive knowledge packages containing timestamps, original-language terms, translations, and citations are distinct from redistributing video binaries, though any close derivative verbatim transcripts should carry clear attribution and compatible licensing notes.
- **Re-hosting video or clips:** Any publicly hosted clipped or transcoded derivatives of `CC BY-SA 3.0` or `4.0` footage must carry full attribution, link to the exact license version, note modifications (e.g. clipping, re-encoding), and share derivatives under compatible ShareAlike terms.
- **Third-party rights beyond copyright:** Students/bystanders in `Enxertia_por_garfagem.webm` are filmed outdoors in an instructional setting; avoid facial cropping or identifying non-credited bystanders.

## 4. Attribution Template

Always render creator credit, original Wikimedia Commons source link, exact license identifier and URL, and transformation notes alongside every embedded or referenced asset.
