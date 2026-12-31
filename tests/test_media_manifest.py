"""Validate committed media manifests against schemas/media-manifest.v1.schema.json."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
from knowrelay_core.manifest import MediaManifest

ROOT = Path(__file__).resolve().parents[1]


def test_grafting_manifest_valid_and_uncommitted_derivatives() -> None:
    path = ROOT / "media" / "manifests" / "enxertia_por_garfagem.manifest.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    manifest = MediaManifest.model_validate(raw)

    assert manifest.status == "acquired_and_inspected"
    assert manifest.sha1_local_verified is True
    assert manifest.sha256_local is not None and len(manifest.sha256_local) == 64
    assert manifest.inspection_findings is not None
    assert manifest.inspection_findings.audio_present is True
    assert "pt-BR" in manifest.inspection_findings.spoken_language_observed
    assert len(manifest.derivatives) == 1
    assert manifest.derivatives[0].committed_to_git is False
    assert manifest.derivatives[0].original_start_ms == 187000
    assert manifest.derivatives[0].original_end_ms == 236000

    schema = json.loads((ROOT / "schemas" / "media-manifest.v1.schema.json").read_text())
    jsonschema.validate(instance=manifest.model_dump(mode="json"), schema=schema)


def test_planned_assets_manifest_valid() -> None:
    path = ROOT / "media" / "manifests" / "planned-assets.manifest.json"
    raw = json.loads(path.read_text(encoding="utf-8"))
    schema = json.loads((ROOT / "schemas" / "media-manifest.v1.schema.json").read_text())

    assert len(raw["assets"]) == 6
    for asset in raw["assets"]:
        manifest = MediaManifest.model_validate(asset)
        assert manifest.status == "metadata_only_planned"
        jsonschema.validate(instance=manifest.model_dump(mode="json"), schema=schema)
