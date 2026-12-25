#!/usr/bin/env python3
"""Run on hosted CI or the existing remote host, not as a laptop build."""
import pathlib, subprocess, tempfile

root = pathlib.Path(__file__).resolve().parent.parent
with tempfile.TemporaryDirectory(prefix="ai-mmo-encounter-wire-") as directory:
    binary = str(pathlib.Path(directory) / "wire-test")
    subprocess.run(["c++", "-std=c++17", "-pthread", "-Wall", "-Wextra", "-Werror",
                    "scripts/test-dungeon-encounter-transport.cpp", "-o", binary], cwd=root, check=True)
    subprocess.run([binary], check=True)
    wires = subprocess.check_output(["bun", "run", "scripts/dungeon-encounter-wire-fixture.ts"], cwd=root / "sidecar")
    subprocess.run([binary, "--stdin"], input=wires, check=True)
