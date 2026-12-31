# Media Hosting & Playback Investigation (Phase 2)

- **Date:** 2026-12-31
- **Status:** Research complete; **no Cloudflare R2 bucket or external storage provisioned in Phase 2.**

## Verified Live Wikimedia Commons HTTP Headers (2026-12-31)

Tested with `Origin: https://knowrelay.elasticbanana.com` and `Range: bytes=0-1023`:

| Asset | `GET` Range Result | `Accept-Ranges` | `Content-Type` | `Access-Control-Allow-Origin` | Compatibility Notes |
| --- | --- | --- | --- | --- | --- |
| `Enxertia_por_garfagem.webm` | **`206 Partial Content`** (`bytes 0-1023/27360853`) | `bytes` | **`audio/webm`** *(quirk!)* | `*` | Supports byte-range seeking and CORS; VP8/Vorbis inside WebM plays in Chromium/Firefox, **but `audio/webm` MIME header** and older Safari WebM quirks warrant testing before relying on hotlinking. |
| `Pottery_02.webm` | `416` on `HEAD` (use `GET` for range) | `bytes` | `video/webm` | `*` | 235 MB VP9/Opus full 1080p; CORS & byte-range advertised. |
| `Hexagonal_origami_box_part_1.ogv` | `416` on `HEAD` | `bytes` | `application/ogg` | `*` | **Ogg Theora** — unsupported natively in Safari and unreliable seeking (`Broken file, keyframe not correctly marked` in FFmpeg). Must transcode to MP4 (H.264/AAC) or VP9/Opus WebM for reliable cross-browser playback. |

*(Note: Wikimedia Commons returned `HTTP/2 416` to `HEAD` requests carrying a `Range` header, whereas `GET` with `Range: bytes=0-1023` properly returned `HTTP/2 206 Partial Content`.)*

## Lawful Playback Options for Future Public Deployment

1. **Direct Wikimedia Commons hotlinking (zero hosting cost, ShareAlike preserved at source):**
   - Viable for `Pottery_02.webm` (and tentatively `Enxertia_por_garfagem.webm` on Chromium/Firefox), with full attribution links.
   - **Not viable** for `.ogv` Theora Origami files on Safari/iOS or exact seeking.
2. **Dedicated Cloudflare R2 bucket (recommended for Phase 6 production, deferred):**
   - Independent app-scoped bucket (never shared with other Elastic Banana apps per `WPS-24`), serving transcoded H.264/AAC `.mp4` + VP9/Opus `.webm` derivatives with verified `Content-Type`, HTTP `206` byte-range support, explicit CORS allowlist (`https://knowrelay.elasticbanana.com`), and **CC BY-SA 3.0/4.0 attribution + modification notices** rendered alongside every video.
   - Zero public `r2.dev` exposure for private/draft media.
3. **Local Phase 2 development:**
   - Vite dev-only middleware (`app/localDevPlugin.ts`, excluded from `dist/`) serves local `media/raw/` and `media/derivatives/` files with true HTTP `206 Partial Content` byte-range support for reliable automated browser testing.
