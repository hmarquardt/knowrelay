# Evaluation Strategy

## 1. Core Integrity Rules

1. **No self-grading circularity:** Never treat a second Gemini response as sole proof that the first Gemini response is accurate.
2. **Honest labeling:** Without independent human/expert ground truth, every report is labeled `preliminary_unverified`.
3. **Preserve provenance:** Record model ID, prompt version, video FPS, media resolution, token usage, cost, and latency on every package.

## 2. Phase 0E Metrics

Implemented deterministically in `packages/knowrelay_core/evaluation.py` (`schemas/evaluation-report.v1.schema.json`):

1. **Procedural action coverage** (matched against a preliminary inspection rubric or future ground truth).
2. **Sequence and dependency accuracy** (deterministic acyclic DAG + stage consistency check; semantic order requires human review).
3. **Timestamp evidence accuracy** (deterministic bounds check against verified media duration; semantic alignment check requires human review).
4. **Technical translation consistency** (shared stable node-ID alignment across `pt-BR` and `en`, side-by-side literal vs technical meaning).
5. **Unsupported assertion count** (flags actions labeled `observed_action`, `spoken_instruction`, or `independently_verified_fact` that lack `evidence_ids`).
6. **Schema validity** (strict Pydantic v2 + JSON Schema Draft 2020-12 check).
7. **Unanswered question identification** (counts explicit `unresolved` items rather than letting the model invent tacit steps).
8. **Inference cost (USD)** (recorded from `usage_metadata` including thinking tokens).
9. **End-to-end processing latency (ms)**.

## 3. Known Video Sampling & Perception Limitations

From direct inspection of `Enxertia_por_garfagem.webm`:
- **Pillarboxed portrait framing:** Active image occupies only the center vertical band inside `960×540`, reducing effective pixel resolution on thin plant stems and cuts.
- **Hand occlusion:** Professor's hands frequently cover the cleft depth, knife edge, and cambium-alignment seam during insertion and wrapping.
- **Rapid blade cuts:** 1 FPS static sampling can miss wedge-cut angle, pressure, and single-stroke technique.
- **Outdoor audio & overlapping speech:** Ambient outdoor noise and student questions overlapping with the professor require careful `source_excerpt` fidelity and explicit `audio_clarity` uncertainties when words are indistinct.

## 4. Human Verification Requirements

- **Bilingual Portuguese (Brazil) / English reviewer:** Verify verbatim spoken excerpts, literal vs technical meanings of terms (*porta-enxerto*, *garfo*, *fenda cheia*, *fenda vazia*, *inglês simples*, *fitilho*, *saco de dindin*, *seiva*), and subtle phrasing.
- **Horticultural / grafting domain expert:** Verify cut geometry, rootstock/scion selection criteria, cambium alignment claims, and any error/recovery guidance before marking items `domain_expert_verified`.

## 5. Future Held-Out Evaluation Benchmark (Phase 4)

The three Wikimedia Commons crochet videos (`CC BY 4.0`) paired with Wikibooks `Introduction_to_Crochet/Stitches` (`CC BY-SA 4.0`) provide a clean benchmark design:
- Feed **only the video** to Gemini (no text reference in prompt).
- Hold out the Wikibooks written instructions for deterministic/human post-hoc comparison of stitch steps, terminology, and sequence completeness.
- Verify licenses and attribute third-party music (`Imagefilm 048 © Sascha Ende` on `How_to_crochet_3_sc_into_ch.webm`) prior to any processing.
