"""Prepare the matching upstream FFmpeg WASM source distribution for R2."""
from __future__ import annotations

import concurrent.futures
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCK = ROOT / "third_party" / "ffmpeg-wasm-0.12.10-sources.json"
DEST = ROOT / ".wrangler" / "ffmpeg-sources-0.12.10"


def download(repo: str, revision: str) -> Path:
    name = repo.replace("/", "--") + "-" + revision[:12] + ".tar.gz"
    path = DEST / name
    if not path.exists():
        temporary = path.with_suffix(".part")
        subprocess.run([
            "curl", "--fail", "--silent", "--show-error", "--location", "--retry", "3",
            f"https://codeload.github.com/{repo}/tar.gz/{revision}",
            "--output", str(temporary),
        ], check=True)
        temporary.replace(path)
    return path


def main() -> None:
    DEST.mkdir(parents=True, exist_ok=True)
    entries = json.loads(LOCK.read_text())
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        snapshots = list(pool.map(
            lambda item: download(item[0], item[1]["revision"]), entries.items(),
        ))
    shutil.copyfile(LOCK, DEST / "source-lock.json")
    readme = DEST / "README.txt"
    readme.write_text(
        "FFmpeg WebAssembly 0.12.10 single-thread source distribution\n\n"
        "The core binary is distributed under GPL-2.0-or-later. The FFmpeg archive "
        "contains COPYING.GPLv2. Other component licenses are included in the "
        "respective source archives.\n\n"
        "Use the ffmpeg.wasm release archive for its Dockerfile, build scripts, "
        "fftools changes and Emscripten bindings. That release Dockerfile uses "
        "Emscripten SDK 3.1.40 and FFmpeg n5.1.4. Source-lock.json records the "
        "dependency recipe refs and resolved source revisions. "
        "For a locked build, map the Dockerfile dependency refs to these snapshots.\n\n"
        "This source distribution covers the separately distributed FFmpeg tool. "
        "It does not select a license for KnowRelay.\n",
        encoding="utf8",
    )
    output = DEST / "source.tar.gz"
    with tarfile.open(output, "w:gz", compresslevel=1) as archive:
        archive.add(readme, arcname=readme.name)
        archive.add(DEST / "source-lock.json", arcname="source-lock.json")
        for snapshot in snapshots:
            archive.add(snapshot, arcname=f"upstream/{snapshot.name}")
    print(f"Prepared {output.relative_to(ROOT)} ({output.stat().st_size:,} bytes).")


if __name__ == "__main__":
    main()
