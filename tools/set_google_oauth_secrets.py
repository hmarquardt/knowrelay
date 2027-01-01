"""Upload GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to Cloudflare Worker `knowrelay` via stdin.

Reads values from ~/.config/secrets/knowrelay.env (or interactive getpass) without ever
printing, logging, or writing secret values to the repository.
"""

from __future__ import annotations

import getpass
import subprocess
from pathlib import Path

SECRETS_FILE = Path.home() / ".config" / "secrets" / "knowrelay.env"


def _read_local_file() -> dict[str, str]:
    out: dict[str, str] = {}
    if not SECRETS_FILE.is_file():
        return out
    for raw in SECRETS_FILE.read_text(encoding="utf-8").splitlines():
        s = raw.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        out[k.strip()] = v.strip().strip("'\"")
    return out


def _put_secret(name: str, value: str) -> None:
    proc = subprocess.run(
        [
            "npx",
            "--yes",
            "wrangler@4.156.0",
            "secret",
            "put",
            name,
            "--name",
            "knowrelay",
        ],
        input=value,
        text=True,
        check=True,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Failed to set Worker secret {name}")


def main() -> int:
    existing = _read_local_file()
    client_id = existing.get("GOOGLE_CLIENT_ID", "").strip() or input(
        "Paste GOOGLE_CLIENT_ID (ends with .apps.googleusercontent.com): "
    ).strip()
    client_secret = existing.get("GOOGLE_CLIENT_SECRET", "").strip() or getpass.getpass(
        "Paste GOOGLE_CLIENT_SECRET (input hidden): "
    ).strip()
    owner_email = existing.get("KNOWRELAY_OWNER_EMAIL", "").strip() or input(
        "Owner Google email (optional, grants admin summary access): "
    ).strip()

    if not client_id.endswith(".apps.googleusercontent.com"):
        raise SystemExit("GOOGLE_CLIENT_ID must end with .apps.googleusercontent.com")
    if len(client_secret) < 12:
        raise SystemExit("GOOGLE_CLIENT_SECRET looks too short")

    _put_secret("GOOGLE_CLIENT_ID", client_id)
    _put_secret("GOOGLE_CLIENT_SECRET", client_secret)
    if owner_email:
        _put_secret("KNOWRELAY_OWNER_EMAIL", owner_email)

    print("Successfully pushed Google OAuth secrets to Worker `knowrelay` (values redacted).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
