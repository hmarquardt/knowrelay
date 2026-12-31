"""Schema validation and graph-integrity tests using a SYNTHETIC fixture (not a model output)."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest
from knowrelay_core.models import KnowledgePackage
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[1]


def make_synthetic_bilingual_package() -> dict:
    """Build a clearly synthetic pt-BR/en test fixture for schema verification only."""
    tx_prov = {
        "generator_type": "human",
        "model_id": None,
        "prompt_version": None,
        "created_at": "2026-12-31T20:00:00Z",
        "review_status": "preliminary_self_review",
        "reviewer_note": "Synthetic unit-test fixture; not a Gemini API extraction.",
    }
    return {
        "package_id": "synthetic-grafting-schema-fixture",
        "schema_version": "1.0.0",
        "revision": 1,
        "created_at": "2026-12-31T20:00:00Z",
        "source_media": [
            {
                "media_id": "enxertia_01",
                "title": "Enxertia por garfagem (synthetic test reference)",
                "creator": "Nevinho",
                "attribution_text": "Nevinho, Wikimedia Commons, CC BY-SA 3.0",
                "source_url": "https://commons.wikimedia.org/wiki/File:Enxertia_por_garfagem.webm",
                "download_url": "https://upload.wikimedia.org/wikipedia/commons/f/fa/Enxertia_por_garfagem.webm",
                "sha256": "56d08197027baf52db0513633a587ca57260d0f4573f9bf1c06352b823c87f30",
                "sha1_upstream": "763f9391afe66e50dfa4bde62adc56fa4e0490c4",
                "license_id": "CC-BY-SA-3.0",
                "license_url": "https://creativecommons.org/licenses/by-sa/3.0",
                "media_format": "video/webm",
                "duration_seconds": 248.815,
                "width": 960,
                "height": 540,
                "audio_present": True,
                "audio_languages_observed": ["pt-BR"],
                "provenance_notes": "Synthetic fixture referencing verified media metadata.",
            }
        ],
        "source_language": "pt-BR",
        "available_languages": ["pt-BR", "en"],
        "task": {
            "title": {
                "source_language": "pt-BR",
                "source_text": "Enxertia por garfagem — inglês simples",
                "translations": {
                    "en": {
                        "language": "en",
                        "literal_translation": "Grafting by scion — simple English",
                        "technical_meaning": "Whip/splice grafting (inglês simples)",
                        "visual_context_notes": "Synthetic test note.",
                        "ambiguities": ["'inglês simples' is a standard Brazilian grafting term."],
                        "provenance": tx_prov,
                    }
                },
            },
            "description": {
                "source_language": "pt-BR",
                "source_text": "Demonstração sintética de esquema.",
                "translations": {
                    "en": {
                        "language": "en",
                        "literal_translation": "Synthetic schema demonstration.",
                        "technical_meaning": "Unit-test fixture only; not extracted by a model.",
                        "ambiguities": [],
                        "provenance": tx_prov,
                    }
                },
            },
            "objectives": [
                {
                    "source_language": "pt-BR",
                    "source_text": "Validar integridade de nós compartilhados.",
                    "translations": {},
                }
            ],
        },
        "stages": [
            {
                "stage_id": "stage_ingles_simples",
                "order": 1,
                "title": {
                    "source_language": "pt-BR",
                    "source_text": "Inglês simples",
                    "translations": {
                        "en": {
                            "language": "en",
                            "literal_translation": "Simple English",
                            "technical_meaning": "Splice/whip graft",
                            "ambiguities": [],
                            "provenance": tx_prov,
                        }
                    },
                },
                "summary": {
                    "source_language": "pt-BR",
                    "source_text": "Corte em bisel e amarração com fitilho.",
                    "translations": {},
                },
                "action_ids": ["act_align_bark", "act_cover_bag"],
            }
        ],
        "actions": [
            {
                "action_id": "act_align_bark",
                "stage_id": "stage_ingles_simples",
                "order": 1,
                "title": {
                    "source_language": "pt-BR",
                    "source_text": "Alinhar cascas e amarrar com fitilho",
                    "translations": {
                        "en": {
                            "language": "en",
                            "literal_translation": "Match barks and tie with ribbon",
                            "technical_meaning": (
                            "Align cambium/bark layers and bind with grafting tape"
                        ),
                            "ambiguities": [],
                            "provenance": tx_prov,
                        }
                    },
                },
                "instruction": {
                    "source_language": "pt-BR",
                    "source_text": "As cascas devem coincidir para haver transferência de seiva.",
                    "translations": {
                        "en": {
                            "language": "en",
                            "literal_translation": "The barks must coincide for sap transfer.",
                            "technical_meaning": (
                            "Align bark/cambium on at least one side so vascular flow can resume."
                        ),
                            "ambiguities": [],
                            "provenance": tx_prov,
                        }
                    },
                },
                "evidence_ids": ["ev_wrap_01"],
                "uncertainty_ids": ["unc_knife_angle"],
                "epistemic_status": "spoken_instruction",
            },
            {
                "action_id": "act_cover_bag",
                "stage_id": "stage_ingles_simples",
                "order": 2,
                "title": {
                    "source_language": "pt-BR",
                    "source_text": "Cobrir com saquinho de dindin",
                    "translations": {
                        "en": {
                            "language": "en",
                            "literal_translation": "Cover with ice-pop bag",
                            "technical_meaning": (
                            "Cover graft union with a narrow plastic humidity bag"
                        ),
                            "ambiguities": [],
                            "provenance": tx_prov,
                        }
                    },
                },
                "instruction": {
                    "source_language": "pt-BR",
                    "source_text": "Deixar folga na ponta para a brotação.",
                    "translations": {
                        "en": {
                            "language": "en",
                            "literal_translation": "Leave slack at the tip for sprouting.",
                            "technical_meaning": (
                            "Avoid tying tightly at the apex so emerging shoots have clearance."
                        ),
                            "ambiguities": [],
                            "provenance": tx_prov,
                        }
                    },
                },
                "dependencies": [
                    {
                        "depends_on_action_id": "act_align_bark",
                        "dependency_type": "sequential",
                    }
                ],
                "evidence_ids": ["ev_bag_01"],
                "uncertainty_ids": [],
                "epistemic_status": "spoken_instruction",
            },
        ],
        "terminology": [
            {
                "term_id": "term_fitilho",
                "source_language": "pt-BR",
                "source_term": "fitilho",
                "literal_translation": "thin plastic ribbon",
                "technical_equivalent": "grafting tape / budding strip",
                "evidence_ids": ["ev_wrap_01"],
                "review_status": "unreviewed",
            }
        ],
        "evidence": [
            {
                "evidence_id": "ev_wrap_01",
                "media_id": "enxertia_01",
                "start_ms": 204000,
                "end_ms": 213000,
                "modality": "audiovisual",
                "epistemic_status": "spoken_instruction",
                "source_excerpt": (
                    "As cascas, como eu falei, devem coincidir, né? "
                    "Para haver transferência de seiva."
                ),
                "visual_observation": "Instructor wraps thin transparent tape around joined stem.",
                "english_gloss": "The bark layers must align for sap transfer.",
            },
            {
                "evidence_id": "ev_bag_01",
                "media_id": "enxertia_01",
                "start_ms": 225000,
                "end_ms": 235000,
                "modality": "audiovisual",
                "epistemic_status": "spoken_instruction",
                "source_excerpt": (
                    "Não bote muito apertado aqui não, deixa uma folga porque às vezes "
                    "sai brotação aqui bem na ponta."
                ),
                "visual_observation": "Instructor slides small clear plastic sleeve over scion.",
                "english_gloss": "Leave slack at the tip so new shoots can emerge.",
            },
        ],
        "uncertainties": [
            {
                "uncertainty_id": "unc_knife_angle",
                "category": "sampling_limitation",
                "question": "What exact blade angle is used for the splice cut?",
                "why_unresolved": (
                    "Portrait video is pillarboxed inside 960x540 and cut occurs rapidly."
                ),
                "related_node_ids": ["act_align_bark"],
                "evidence_ids": ["ev_wrap_01"],
                "resolution_status": "unresolved",
            }
        ],
        "human_review": {
            "status": "unreviewed",
            "reviewers": [],
            "notes": "Synthetic unit-test fixture.",
        },
        "inference_provenance": [
            {
                "run_id": "synthetic-fixture",
                "provider": "manual_fixture",
                "model_id": "none",
                "prompt_version": "test-v1",
                "input_tokens": 0,
                "output_tokens": 0,
                "thinking_tokens": 0,
                "estimated_cost_usd": 0.0,
                "latency_ms": 0,
                "timestamp_utc": "2026-12-31T20:00:00Z",
                "verified_against_ground_truth": False,
            }
        ],
    }


def test_valid_package_matches_pydantic_and_json_schema() -> None:
    payload = make_synthetic_bilingual_package()
    pkg = KnowledgePackage.model_validate(payload)
    assert pkg.schema_version == "1.0.0"
    assert pkg.actions[0].title.translations["en"].technical_meaning.startswith("Align cambium")

    schema = json.loads((ROOT / "schemas" / "knowledge-package.v1.schema.json").read_text())
    jsonschema.validate(instance=pkg.model_dump(mode="json"), schema=schema)


def test_cyclic_dependency_rejected() -> None:
    payload = make_synthetic_bilingual_package()
    payload["actions"][0]["dependencies"] = [
        {"depends_on_action_id": "act_cover_bag", "dependency_type": "sequential"}
    ]
    with pytest.raises(ValidationError, match="Cyclic action dependency"):
        KnowledgePackage.model_validate(payload)


def test_evidence_timestamp_out_of_bounds_rejected() -> None:
    payload = make_synthetic_bilingual_package()
    payload["evidence"][0]["end_ms"] = 999999
    with pytest.raises(ValidationError, match="exceeds duration"):
        KnowledgePackage.model_validate(payload)


def test_independently_verified_requires_source() -> None:
    payload = make_synthetic_bilingual_package()
    payload["actions"][0]["epistemic_status"] = "independently_verified_fact"
    with pytest.raises(ValidationError, match="verification_source"):
        KnowledgePackage.model_validate(payload)


def test_expert_resolved_uncertainty_blocked_when_unreviewed() -> None:
    payload = make_synthetic_bilingual_package()
    payload["uncertainties"][0]["resolution_status"] = "resolved_by_human_expert"
    payload["uncertainties"][0]["resolution_note"] = "Claimed resolved."
    with pytest.raises(ValidationError, match="unreviewed"):
        KnowledgePackage.model_validate(payload)
