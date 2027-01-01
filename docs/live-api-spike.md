# Phase 3B — Gemini Live Interactions API Technical Spike

- **Date:** 2026-12-31
- **Script:** [spike_gemini_live.py](file:///Users/hmarquardt/knowrelay/tools/spike_gemini_live.py)
- **Ledger:** `reports/local/phase3/live-ledger.json` (git-ignored; cumulative spike spend **`$0.111677`** of `$2.00` Live ceiling across iterative protocol verification runs)
- **Test Label:** `technical_replay_spike_not_human_session` (uses one extracted origami reference frame, never claimed as a live human coaching test)
- **SDK Isolation:** Python `google-genai` kept at `2.33.0` (no repo-wide upgrade); `@google/genai@3.12.0` installed solely inside `app/` for browser `InteractionWebRTCTransport`.

## Model Comparison (Live Measured Results)

| Metric | `gemini-live-1` (**Selected**) | `gemini-live-duplex-1` (Rejected) |
| --- | --- | --- |
| `POST /v1beta/interactions` | `200 OK` (`402 ms`) | `200 OK` (`542 ms`) |
| `POST /v1beta/interactions/{id}/auth_tokens` | `200 OK` (`142 ms`, returns `auth_token` + `expires_at`) | `200 OK` (`152 ms`) |
| WebSocket connect (`wss://.../interactions/live`) | `154 ms` | `200 ms` |
| Time to first feedback | **`480 ms`** (`output.audio.start` + `output.transcript.delta` + 30 PCM chunks) | N/A — returned `invalid_request` error |
| Discrete text `input` support | **Yes** | **No** (`"Text and discrete content inputs are not supported for this model."`) |
| Structured tool call (`report_observation`) | **Yes** — called natively with honest `insufficient_visibility` | Not reached |
| `POST .../cancel` (REST) | **HTTP `400`** (`"Cancelling this interaction is not supported."`) | **HTTP `400`** |
| `DELETE /v1beta/interactions/{id}` (REST) | **HTTP `200`** (`358 ms`) | **HTTP `200`** (`311 ms`) |
| WS close after `DELETE` + `interaction.cancel` | Received `interaction.cancelled` (double-`l`), closed code **`1000`** | Did not observe terminal event within 3s window |
| Pricing (conservative estimate) | **`~$0.045/min`** (`$3/$12` per 1M audio tokens baseline) | **`~$0.12/min`** (`$0.105/min` audio+1FPS video + async thinking) |

## Verified Live Interactions Wire Details

1. **Auth token creation:** `POST /v1beta/interactions/{id}/auth_tokens` returns `{ "auth_token": "auth_tokens/<hex>", "expires_at": "<RFC3339>" }` (note field name is `expires_at`, not `expire_time`).
2. **First WS frame:** Must be `{"event_type": "interaction.connect", "id": "<interaction_id>"}`.
3. **Wire framing:** Server sends JSON control/transcript/tool events as **UTF-8 `bytes` frames** (not just text frames); clients must decode UTF-8 before falling back to raw audio.
4. **Image/video frame delivery (critical empirical finding):** Inline `{"type": "image"}` inside `input.content` is ignored by `gemini-live-1`, and sending `input.video.append` with `0 ms` delay before `input` text can miss ingestion. Sending `input.video.append` (`mime_type: "image/jpeg"`, `stream_id: "camera"`, max `1 FPS`, raw JPEG `< 48 KiB` — verified `16,232 bytes`) followed by `~1.1s` before discrete `{"event_type": "input", "mode": "immediate", "content": [{"type": "text", ...}]}` achieved accurate visual perception: `"A pair of hands is folding a colorful printed paper over a black surface."`
5. **Tool result:** `{"event_type": "function_result", "call_id": "...", "name": "...", "result": {...}}`.
6. **Cancellation event spelling:** Server emits `"interaction.cancelled"` (double-`l`).
7. **Browser transport:** Native WebRTC uses `@google/genai@3.12.0` `InteractionWebRTCTransport` + `ai.interactions.connect(id, { transport, api_version: "v1beta" })` with ephemeral `auth_token`.

## Decision

Select **`gemini-live-1`** as the primary KnowRelay Live coaching model:
- Lowest latency (`480 ms` to first feedback).
- Native structured `function_call` support.
- Supports both continuous media and discrete accessible text questions.
- Clean `interaction.cancelled` + code `1000` close behavior.
- Roughly **2.6× lower cost** than `gemini-live-duplex-1`.
