"""Versioned local extraction cache keyed by input media and config hashes (Phase 1G)."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path


def compute_extraction_cache_key(
    *,
    video_sha256: str,
    model_id: str,
    prompt_version: str,
    media_resolution: str,
    fps: float,
    max_output_tokens: int,
    source_language: str,
    target_language: str,
    domain_context: str | None = None,
    wire_schema_version: str = "1.1.0",
) -> str:
    payload = {
        "video_sha256": video_sha256,
        "model_id": model_id,
        "prompt_version": prompt_version,
        "media_resolution": media_resolution,
        "fps": fps,
        "max_output_tokens": max_output_tokens,
        "source_language": source_language,
        "target_language": target_language,
        "domain_context": (domain_context or "").strip(),
        "wire_schema_version": wire_schema_version,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


class ExtractionCache:
    """Stores raw wire responses locally inside git-ignored reports/local/phase1/cache/."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir

    def _entry_path(self, key: str) -> Path:
        return self.cache_dir / f"{key}.json"

    def get(self, key: str) -> dict[str, object] | None:
        path = self._entry_path(key)
        if not path.is_file():
            return None
        return json.loads(path.read_text(encoding="utf-8"))

    def put(self, key: str, payload: dict[str, object]) -> Path:
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self._entry_path(key)
        path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
        return path
