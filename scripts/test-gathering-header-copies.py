"""The ALE and Playerbots installed copies must coexist in one translation unit."""
from pathlib import Path
import shutil
import subprocess
import tempfile

header = Path(__file__).resolve().parents[1] / "runtime/native/AiMmoGatheringObservation.h"
with tempfile.TemporaryDirectory(prefix="ai-mmo-gathering-headers-") as directory:
    fixture = Path(directory)
    for module in ("ale", "playerbots"):
        (fixture / module).mkdir()
        shutil.copyfile(header, fixture / module / header.name)
    source = fixture / "copies.cpp"
    source.write_text('#include "ale/AiMmoGatheringObservation.h"\n'
                      '#include "playerbots/AiMmoGatheringObservation.h"\n'
                      'int main() { AiMmoGatheringObservation::Requirement r{182, 1}; return r.value != 1; }\n')
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", str(source),
                    "-o", str(fixture / "copies")], check=True)
    subprocess.run([str(fixture / "copies")], check=True)
print("Gathering observation installed header copies PASS")
