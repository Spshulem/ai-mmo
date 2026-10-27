#!/usr/bin/env python3
"""Ensure every tracked runtime patch is syntactically reproducible."""

from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
patches = sorted((root / "runtime" / "patches").glob("*.patch"))
assert patches, "runtime patch catalog is empty"

for patch in patches:
    subprocess.run(
        ["git", "apply", "--numstat", str(patch)],
        check=True,
        capture_output=True,
        text=True,
    )

print(f"PASS runtime patch syntax: {len(patches)} reproducible patches")
