"""Tests for tools/secret_scan.py using dynamically constructed synthetic strings."""

from __future__ import annotations

from pathlib import Path

from tools.secret_scan import scan_bytes, scan_filename, scan_repository

ROOT = Path(__file__).resolve().parents[1]


def test_detects_synthetic_gemini_and_openrouter_keys() -> None:
    fake_gemini = ("AIza" + "Sy" + "A" * 33).encode()
    assert "google_gemini_api_key" in scan_bytes(fake_gemini)

    fake_or = ("sk-or-v1-" + "a1b2" * 16).encode()
    assert "openrouter_api_key" in scan_bytes(fake_or)

    fake_gh = ("ghp_" + "Z" * 36).encode()
    assert "github_token" in scan_bytes(fake_gh)

    fake_aws = ("AKIA" + "0123456789ABCDEF").encode()
    assert "aws_access_key" in scan_bytes(fake_aws)


def test_allows_placeholder_env_example() -> None:
    sample = b"GEMINI_API_KEY=your-gemini-api-key-here\nOPENROUTER_API_KEY=\n"
    assert scan_bytes(sample) == []


def test_flags_forbidden_files_and_media_binaries() -> None:
    assert "forbidden_private_file" in scan_filename(".env")
    assert "forbidden_private_file" in scan_filename("publishing-registry.json")
    assert "forbidden_media_binary" in scan_filename("media/clip.webm")
    assert "forbidden_local_artifact_path" in scan_filename("reports/local/budget-ledger.json")
    assert scan_filename(".env.example") == []


def test_workspace_repository_scan_clean() -> None:
    report = scan_repository(ROOT)
    assert report["publication_scan_passed"] is True, report["publication_findings"]
    assert report["history_findings"] == []
