"""Evaluate a KnowledgePackage JSON against schema, rubric, and optional frozen reference."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from knowrelay_core.evaluation import evaluate_package
from knowrelay_core.models import KnowledgePackage


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True)
    parser.add_argument("--rubric", type=Path, default=None)
    parser.add_argument("--reference", type=Path, default=None)
    parser.add_argument("--full-video", action="store_true")
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    pkg = KnowledgePackage.model_validate_json(args.package.read_text(encoding="utf-8"))
    rubric = json.loads(args.rubric.read_text(encoding="utf-8")) if args.rubric else None
    reference = json.loads(args.reference.read_text(encoding="utf-8")) if args.reference else None
    report = evaluate_package(
        pkg,
        rubric=rubric,
        reference=reference,
        is_full_video=args.full_video,
    )
    rendered = report.model_dump_json(indent=2) + "\n"

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
