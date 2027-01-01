"""Export or verify versioned JSON Schemas from Pydantic v2 models."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from knowrelay_core.app_contract import AppPackageView
from knowrelay_core.evaluation import EvaluationReport
from knowrelay_core.live_coaching import LiveObservation
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import KnowledgePackage

ROOT = Path(__file__).resolve().parents[1]
SCHEMAS_DIR = ROOT / "schemas"

SCHEMA_TARGETS = {
    "knowledge-package.v1.schema.json": KnowledgePackage,
    "media-manifest.v1.schema.json": MediaManifest,
    "evaluation-report.v1.schema.json": EvaluationReport,
    "app-contract.v1.schema.json": AppPackageView,
    "live-observation.v1.schema.json": LiveObservation,
}


def render_schema(model_cls: type) -> str:
    schema = model_cls.model_json_schema()
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    return json.dumps(schema, indent=2, sort_keys=True) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify exported schema files match current Pydantic models without writing.",
    )
    args = parser.parse_args()

    SCHEMAS_DIR.mkdir(parents=True, exist_ok=True)
    mismatches: list[str] = []

    for filename, model_cls in SCHEMA_TARGETS.items():
        path = SCHEMAS_DIR / filename
        expected = render_schema(model_cls)
        if args.check:
            if not path.is_file() or path.read_text(encoding="utf-8") != expected:
                mismatches.append(filename)
        else:
            path.write_text(expected, encoding="utf-8")
            print(f"Wrote {path.relative_to(ROOT)}")

    if mismatches:
        print(f"Schema drift detected: {', '.join(mismatches)}", file=sys.stderr)
        return 1
    if args.check:
        print(f"All {len(SCHEMA_TARGETS)} JSON Schemas match Pydantic models.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
