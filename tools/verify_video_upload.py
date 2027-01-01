"""Exercise a private multipart upload and optionally the Gemini Files API, without inference.

Use a synthetic file for remote validation. This creates a private draft, reconnects to
resume the transfer, checks range reads, and deletes the draft and any Gemini file.
"""

from __future__ import annotations

import argparse
import hashlib
import math
from pathlib import Path

import httpx
from knowrelay_admin import _read_owner_token


def verify(file: Path, origin: str, duration: float, files_api: bool) -> None:
    checksum = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 ** 2), b""):
            checksum.update(block)
    digest = checksum.hexdigest()
    length = file.stat().st_size
    auth = {
        "Authorization": f"Bearer {_read_owner_token()}",
        "X-KnowRelay-CSRF": "1",
        "Origin": origin,
    }
    mime = {"mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm"}[file.suffix[1:]]
    with httpx.Client(base_url=origin, headers=auth, timeout=90) as client:
        created = client.post("/api/create/jobs", json={
            "title": "Synthetic upload verification", "creator": "KnowRelay test fixture",
            "description": "Temporary private transfer and byte-range verification",
            "source_language": "en", "duration_seconds": duration, "file_size_bytes": length,
            "sha256": digest, "mime_type": mime,
        }).raise_for_status().json()
        job = f"/api/create/jobs/{created['job']['job_id']}"
        try:
            upload = f"{job}/upload"
            state = client.post(upload, params={"action": "start"}).raise_for_status().json()
            part_size = state["partSize"]
            with file.open("rb") as stream:
                first = stream.read(part_size)
                sent = {"X-KnowRelay-Part-SHA256": hashlib.sha256(first).hexdigest()}
                first_part = client.put(upload, params={"part": 1}, headers=sent, content=first)
                first_part.raise_for_status()
            # Use a new client to verify persisted transfer state across connections.
            with httpx.Client(base_url=origin, headers=auth, timeout=90) as reconnect:
                state = reconnect.post(upload, params={"action": "start"}).raise_for_status().json()
                assert state["received"] == [1]
                with file.open("rb") as stream:
                    stream.seek(part_size)
                    for part in range(2, math.ceil(length / part_size) + 1):
                        block = stream.read(part_size)
                        sha = hashlib.sha256(block).hexdigest()
                        reconnect.put(upload, params={"part": part}, content=block, headers={
                            "X-KnowRelay-Part-SHA256": sha,
                        }).raise_for_status()
                result = reconnect.post(upload, params={"action": "complete"})
                assert result.raise_for_status().json()["complete"]
                with file.open("rb") as stream:
                    for offset in (0, max(0, length - 1024)):
                        expected = min(1024, length - offset)
                        stream.seek(offset)
                        sample = reconnect.get(f"{job}/media", headers={
                            "Range": f"bytes={offset}-{offset + expected - 1}",
                        })
                        assert sample.status_code == 206 and sample.content == stream.read(expected)
                print(f"Resumed and verified {length:,} bytes in R2.", flush=True)
                if files_api:
                    offset = 0
                    for _ in range(math.ceil(length / part_size) + 2):
                        state = reconnect.post(f"{job}/gemini-upload").raise_for_status().json()
                        received = state["uploadedBytes"]
                        assert offset < received <= length
                        offset = received
                        if state["state"] != "UPLOADING":
                            assert offset == length and state["state"] in ("PROCESSING", "ACTIVE")
                            break
                    else:
                        raise AssertionError("Gemini Files API did not finalize")
                    print(f"Gemini Files API received all {offset:,} bytes.", flush=True)
        finally:
            client.delete(job).raise_for_status()
            print("Temporary draft deleted.", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    parser.add_argument("--duration", type=float, required=True)
    parser.add_argument("--origin", default="https://knowrelay.elasticbanana.com")
    parser.add_argument("--files-api", action="store_true")
    args = parser.parse_args()
    verify(args.file, args.origin.rstrip("/"), args.duration, args.files_api)


if __name__ == "__main__":
    main()
