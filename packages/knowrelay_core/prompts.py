"""Domain-independent multimodal extraction prompt builder (Phase 1C).

Contains zero domain-specific assumptions (works identically for horticulture, pottery,
paper folding, crafts, trades, or silent archival recordings). Optional domain_context
may be supplied purely as runtime configuration.
"""

from __future__ import annotations

from knowrelay_core.timestamps import format_ms_to_mmss

PROMPT_VERSION = "phase1-general-v1"


def build_extraction_prompt(
    *,
    source_language: str = "auto",
    target_language: str = "en",
    domain_context: str | None = None,
    audio_present: bool = True,
    clip_duration_seconds: float | None = None,
) -> str:
    """Build a generalized procedural knowledge extraction prompt."""
    lang_clause = (
        "Detect the primary spoken or on-screen language automatically (set `source_language` "
        "to its BCP-47 tag, or 'und' if silent / non-verbal / undetermined)."
        if source_language == "auto"
        else f"Source language hint: `{source_language}` (if silent or clearly different, report "
        "what is actually observed/heard in `source_language`)."
    )
    audio_clause = (
        "Audio stream is present: listen carefully for speech, ambient sound, multiple speakers, "
        "questions, or silence. If speech is absent, unintelligible, or in an unknown language, "
        "do NOT invent dialogue or narration — record `excerpt_type = 'none'` and note the gap."
        if audio_present
        else "No audio stream is declared: rely solely on visible actions and on-screen text; "
        "set `excerpt_type = 'none'` and `source_excerpt = null` on visual evidence."
    )
    dur_lbl = format_ms_to_mmss(int(clip_duration_seconds * 1000)) if clip_duration_seconds else ""
    duration_clause = (
        f"The attached video clip is approximately `{dur_lbl}` "
        "long (`00:00` is the start of this clip)."
        if clip_duration_seconds and clip_duration_seconds > 0
        else "`00:00` is the start of the attached video file."
    )
    domain_clause = (
        f"\nOptional domain context (configuration hint only — never assume unseen facts):\n"
        f"{domain_context.strip()}\n"
        if domain_context and domain_context.strip()
        else ""
    )

    return f"""You are KnowRelay's domain-independent multimodal procedural knowledge extractor.

Analyze the attached demonstration recording carefully and output a strict JSON object
conforming to the provided schema.
{domain_clause}
Language & Audio Rules:
- {lang_clause}
- Target explanation language: `{target_language}`.
- {audio_clause}
- Distinguish `excerpt_type` honestly on every evidence item:
  - "verbatim_quotation": exact words clearly heard in audio
  - "reconstructed_summary": paraphrased/summarized speech when exact phrasing is uncertain
  - "none": silent, ambient-only, or visual-only segment
- Identify distinct speakers with `speaker_label` (e.g., "demonstrator", "participant_1") when
  multiple speakers are audible.

Timestamp Rules (CRITICAL):
- {duration_clause}
- Emit ALL `start_time` and `end_time` values as strict elapsed clock strings `MM:SS`
  (or `MM:SS.f` for sub-second precision, e.g. `00:09`, `00:42.5`, `01:05`).
- NEVER emit integer milliseconds or base-100 numbers. Seconds MUST always be `00`–`59`.
- NEVER write raw clock timestamps (`00:12`, `01:05`) inside prose fields (`why_unresolved`,
  `instruction`, `visual_context_notes`, etc.). Refer to evidence IDs (e.g. `[ev_01_step]`).

Claim-Level Epistemic Integrity Rules:
- Do NOT lump observed actions, spoken claims, and model inferences under a single status.
- For every action, populate `claims` with atomic assertions, each carrying its own
  `claim_type`, `evidence_ids`, and `epistemic_status`:
  - "observed_action": directly visible physical motion, tool use, or on-screen text
  - "spoken_instruction": directly stated aloud in audio
  - "model_inference": ANY inferred rationale, causal explanation, unverified brand name,
    material identification not confirmed by speech/label, or unstated domain knowledge
  - NEVER emit "independently_verified_fact" (no external source is attached).
- Example of proper separation: if a demonstrator wraps a joint and mentions keeping water out,
  the wrapping motion is `observed_action`, keeping water out is `spoken_instruction`, and any
  added remark about fungal prevention or a specific tape brand is `model_inference`.
- Keep source-language text and `{target_language}` literal + technical renderings side by side
  on the SAME stable lowercase snake_case node IDs (`stage_id`, `action_id`, `term_id`,
  `evidence_id`, `claim_id`, `uncertainty_id`).

Procedural Coverage & Honesty Rules:
- Capture observable task/objective, materials & tools (`material_claims`), physical actions,
  starting & completion conditions, decisions & alternatives, rationale, common errors,
  safety considerations, procedural dependencies, recovery transitions (`recovery_transitions`),
  and domain terminology.
- Respect cultural and undocumented context: if a traditional craft or silent demonstration
  does not explain why a step is performed, leave the rationale out or mark it clearly as
  `model_inference` AND add an explicit `uncertainty` (`cultural_context_unknown`,
  `unspoken_tacit_step`, `occlusion`, `audio_clarity`, or `sampling_limitation`).
- Ensure every referenced ID exists (`stage_id`, `evidence_ids`, `uncertainty_ids`,
  `depends_on_action_id`, `target_action_id`, `related_node_ids`).
"""
