"""Scan Git candidate files and Git object history for secrets, private files, and media.

Findings report only file paths, object IDs, and rule names — never matched credential values.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SECRET_RULES: dict[str, re.Pattern[bytes]] = {
    "google_gemini_api_key": re.compile(rb"\bAIza[0-9A-Za-z_-]{35}\b"),
    "openrouter_api_key": re.compile(rb"\bsk-or-v1-[0-9a-fA-F]{40,}\b"),
    "openai_or_anthropic_key": re.compile(rb"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b"),
    "aws_access_key": re.compile(rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "github_token": re.compile(rb"\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b"),
    "private_key": re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    "credential_in_url": re.compile(rb"https?://[^\s/:@\"'<>]+:[^\s/@\"'<>]+@"),
    "literal_credential_assignment": re.compile(
        rb"""(?i)(?:GEMINI_API_KEY|GOOGLE_API_KEY|OPENROUTER_API_KEY|CLOUDFLARE_API_TOKEN|AWS_SECRET_ACCESS_KEY)\s*["']?\s*[:=]\s*["']?([^"'\r\n\s]{12,})["']?"""
    ),
}

ALLOWED_PLACEHOLDER_PREFIXES = (
    b"your-",
    b"placeholder",
    b"replace-",
    b"<",
    b"${",
    b"os.environ",
    b"process.env",
    b"example",
)

FORBIDDEN_FILENAMES = {
    ".env",
    ".dev.vars",
    "publishing-registry.json",
    "release-checklist.json",
    "budget-ledger.json",
}

FORBIDDEN_MEDIA_SUFFIXES = {
    ".webm",
    ".ogv",
    ".ogg",
    ".mp4",
    ".mkv",
    ".mov",
    ".avi",
    ".wav",
    ".mp3",
    ".flac",
    ".m4a",
}


def _git(repo_root: Path, *args: str) -> bytes:
    proc = subprocess.run(
        ["git", *args],
        cwd=repo_root,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        return b""
    return proc.stdout


def scan_bytes(data: bytes) -> list[str]:
    found: set[str] = set()
    for name, pattern in SECRET_RULES.items():
        for match in pattern.finditer(data):
            if name == "literal_credential_assignment":
                value = match.group(1).strip()
                low = value.lower()
                if any(low.startswith(prefix) for prefix in ALLOWED_PLACEHOLDER_PREFIXES):
                    continue
                if low in {b"your-gemini-api-key-here", b"changeme", b"redacted"}:
                    continue
                if not re.fullmatch(rb"[A-Za-z0-9_+/=.!@#$%^&*?~-]{12,}", value):
                    continue
            found.add(name)
    return sorted(found)


def scan_filename(relative: str) -> list[str]:
    issues: list[str] = []
    path = Path(relative)
    name = path.name
    if name in FORBIDDEN_FILENAMES or (name.startswith(".env.") and name != ".env.example"):
        issues.append("forbidden_private_file")
    if path.suffix.lower() in FORBIDDEN_MEDIA_SUFFIXES:
        issues.append("forbidden_media_binary")
    if relative.startswith(("media/raw/", "media/derivatives/", "reports/local/")):
        issues.append("forbidden_local_artifact_path")
    return issues


def scan_repository(repo_root: Path = ROOT) -> dict[str, object]:
    tracked = _git(repo_root, "ls-files", "--cached", "-z").split(b"\0")
    untracked = _git(repo_root, "ls-files", "--others", "--exclude-standard", "-z").split(b"\0")
    candidates = sorted(set(tracked + untracked) - {b""})

    publication_findings: list[dict[str, object]] = []
    for raw in candidates:
        relative = os.fsdecode(raw)
        path = repo_root / relative
        rules = scan_filename(relative)
        if path.is_symlink():
            rules.append("symlink_requires_review")
        elif path.is_file():
            rules.extend(scan_bytes(path.read_bytes()))
        if rules:
            publication_findings.append({"path": relative, "rules": sorted(set(rules))})

    history_findings: list[dict[str, object]] = []
    objects_raw = _git(
        repo_root,
        "cat-file",
        "--batch-all-objects",
        "--batch-check=%(objectname) %(objecttype)",
    ).decode("utf-8", errors="replace")
    object_lines = [line for line in objects_raw.splitlines() if line.strip()]
    for line in object_lines:
        parts = line.split()
        if len(parts) != 2:
            continue
        oid, kind = parts
        if kind in {"blob", "commit", "tag"}:
            rules = scan_bytes(_git(repo_root, "cat-file", kind, oid))
            if rules:
                history_findings.append({"object": oid, "type": kind, "rules": rules})

    commits_raw = _git(repo_root, "rev-list", "--all").decode("utf-8", errors="replace")
    commits_count = len([c for c in commits_raw.splitlines() if c.strip()])

    passed = not publication_findings and not history_findings
    return {
        "publication_files": len(candidates),
        "publication_findings": publication_findings,
        "git_objects_including_unreachable": len(object_lines),
        "git_commits": commits_count,
        "history_findings": history_findings,
        "publication_scan_passed": passed,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    report = scan_repository(args.root.resolve())
    print(json.dumps(report, indent=2))
    return 0 if report["publication_scan_passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
