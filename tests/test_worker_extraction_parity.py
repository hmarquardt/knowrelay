"""Parity tests verifying Worker extraction.ts matches canonical Python Pydantic schemas."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from knowrelay_core.app_contract import AppPackageView
from knowrelay_core.budget import estimate_video_extraction_cost
from knowrelay_core.models import KnowledgePackage

ROOT = Path(__file__).resolve().parents[1]


def test_worker_extraction_matches_python_schemas_and_budget() -> None:
    script = r"""
import {
  compileDraftToPackageAndView,
  estimateVideoExtractionCost,
  parseAndValidateRange,
} from "./worker/src/extraction.ts";

const est = estimateVideoExtractionCost({
  durationSeconds: 30,
  modelId: "gemini-3.8-flash",
  mediaResolution: "high",
  fps: 1.0,
  includeAudio: true,
  promptTokens: 3000,
  expectedOutputTokens: 8000,
  extraTargetLanguagesCount: 0,
});

const range = parseAndValidateRange("00:59", "01:05.5", {
  clipOffsetMs: 0,
  clipDurationMs: 120000,
  sourceDurationMs: 120000,
});

const draft = {
  source_language: "pt-BR",
  target_language: "en",
  task: {
    title: {
      source_text: "Enxertia simples",
      english_literal: "Simple grafting",
      english_technical: "Cleft grafting demonstration",
    },
    description: {
      source_text: "Corte feito em 00:05 para preparar o cavalo.",
      english_literal: "Cut made at 00:05 to prepare the rootstock.",
      english_technical: "Rootstock cut made at 00:05.",
    },
    objectives: ["Prepare rootstock"],
    prerequisites: [],
    required_materials: ["Knife"],
    material_claims: [
      {
        claim_id: "mclm_knife",
        claim_type: "tool_or_material",
        statement_source: "Faca",
        statement_english: "Knife",
        epistemic_status: "independently_verified_fact",
        evidence_ids: ["ev_01_cut"],
      },
    ],
    safety_considerations: [
      {
        safety_id: "safe_blade",
        description_source: "Cuidado com a lâmina.",
        description_english: "Keep fingers clear of the blade.",
        severity: "warning",
        evidence_ids: ["ev_01_cut"],
        epistemic_status: "model_inference",
      },
    ],
    domain_tags: ["horticulture"],
  },
  stages: [
    {
      stage_id: "stg_prep",
      order: 1,
      title: {
        source_text: "Preparação",
        english_literal: "Preparation",
        english_technical: "Rootstock Preparation",
      },
      summary: "Prepare stem",
      action_ids: ["act_cut"],
    },
  ],
  actions: [
    {
      action_id: "act_cut",
      stage_id: "stg_prep",
      order: 1,
      title: {
        source_text: "Cortar o cavalo",
        english_literal: "Cut the horse",
        english_technical: "Make horizontal rootstock cut",
      },
      instruction: {
        source_text: "Faça o corte horizontal em 00:05.",
        english_literal: "Make horizontal cut at 00:05.",
        english_technical: "Cut cleanly across the rootstock.",
        ambiguities: ["Exact blade angle not specified aloud."],
      },
      claims: [
        {
          claim_id: "clm_cut",
          claim_type: "action_step",
          statement_source: "Corta o caule",
          statement_english: "Cuts the stem cleanly",
          epistemic_status: "observed_action",
          evidence_ids: ["ev_01_cut"],
        },
      ],
      evidence_ids: ["ev_01_cut", "ev_bad_base100"],
      uncertainty_ids: ["unc_angle"],
      epistemic_status: "observed_action",
    },
  ],
  terminology: [
    {
      term_id: "term_cavalo",
      source_term: "cavalo",
      literal_translation: "horse",
      technical_equivalent: "rootstock",
      evidence_ids: ["ev_01_cut"],
    },
  ],
  evidence: [
    {
      evidence_id: "ev_01_cut",
      start_time: "00:04",
      end_time: "00:09.5",
      modality: "audiovisual",
      epistemic_status: "observed_action",
      excerpt_type: "reconstructed_summary",
      source_excerpt: "Vamos cortar aqui",
      visual_observation: "Demonstrator makes a horizontal cut.",
      english_gloss: "Let's cut here",
    },
    {
      evidence_id: "ev_bad_base100",
      start_time: "00:75",
      end_time: "00:90",
      modality: "visual",
      epistemic_status: "observed_action",
      excerpt_type: "none",
      visual_observation: "Invalid seconds field must be quarantined.",
    },
  ],
  uncertainties: [
    {
      uncertainty_id: "unc_angle",
      category: "unspoken_tacit_step",
      question: "What exact bevel angle is used?",
      why_unresolved: "Not stated verbally at 00:06.",
      related_node_ids: ["act_cut"],
      evidence_ids: ["ev_01_cut"],
    },
  ],
};

const compiled = compileDraftToPackageAndView(
  draft,
  {
    media_id: "test_clip_01",
    title: "Test Clip",
    creator: "Owner",
    attribution_text: "Owner (CC BY-SA 4.0)",
    source_url: "https://knowrelay.elasticbanana.com/library/",
    download_url: "https://knowrelay.elasticbanana.com/media/test_clip_01",
    sha256: "a".repeat(64),
    license_id: "CC-BY-SA-4.0",
    license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    mime_type: "video/webm",
    duration_seconds: 20,
    width: 640,
    height: 360,
    audio_present: true,
    provenance_notes: "Parity test upload.",
    third_party_rights_notes: "Owner test.",
  },
  {
    run_id: "run_parity_1",
    model_id: "gemini-3.8-flash",
    prompt_version: "phase1-general-v1",
    video_fps: 1.0,
    media_resolution: "high",
    input_tokens: 10000,
    output_tokens: 2000,
    thinking_tokens: 100,
    estimated_cost_usd: 0.03,
    latency_ms: 1200,
    timestamp_utc: "2027-01-01T12:00:00Z",
  },
  {
    packageId: "test-parity-pkg-01",
    extraTranslations: [
      {
        language: "es",
        model_id: "gemini-3.8-flash",
        created_at: "2027-01-01T12:00:00Z",
        task_title: "Injerto simple",
        action_titles: { act_cut: "Cortar el portainjerto" },
        action_instructions: { act_cut: "Realice un corte horizontal." },
      },
    ],
  },
);

console.log(JSON.stringify({ est, range, compiled }));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(proc.stdout)

    py_est = estimate_video_extraction_cost(
        duration_seconds=30,
        model_id="gemini-3.8-flash",
        media_resolution="high",
        fps=1.0,
        include_audio=True,
        prompt_tokens=3000,
        expected_output_tokens=8000,
    )
    assert payload["est"]["total_input_tokens"] == py_est.total_input_tokens
    assert payload["est"]["total_estimated_cost_usd"] == py_est.total_estimated_cost_usd
    assert payload["range"] == [59000, 65500]

    compiled = payload["compiled"]
    pkg = KnowledgePackage.model_validate(compiled["knowledgePackage"])
    view = AppPackageView.model_validate(compiled["appPackageView"])

    assert pkg.source_language == "pt-BR"
    assert pkg.available_languages == ["pt-BR", "en", "es"]
    assert len(pkg.quarantined_evidence) == 1
    assert pkg.quarantined_evidence[0].raw_evidence_id == "ev_bad_base100"
    assert pkg.task.material_claims[0].epistemic_status == "model_inference"
    assert len(compiled["audit"]["downgraded_verified_claims"]) == 1
    assert "00:05" not in pkg.actions[0].instruction.source_text
    assert view.procedure_outline[0].action_title.translations["es"].technical_meaning == (
        "Cortar el portainjerto"
    )
