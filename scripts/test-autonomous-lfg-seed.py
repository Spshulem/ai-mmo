"""Static contract for the Playerbots autonomous-LFG bootstrap patch."""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
seed_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-seed.patch").read_text()
compatible_types_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-compatible-types.patch").read_text()
cap_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-packet-cap.patch").read_text()
patch = seed_patch + compatible_types_patch + cap_patch
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()

required = [
    "sLFGDungeonStore.GetNumRows()",
    "sLFGDungeonStore.LookupEntry(i)",
    "lfg::LFG_TYPE_DUNGEON",
    "lfg::LFG_TYPE_HEROIC",
    "if (list.size() >= 50)",
    "LfgDungeons[TEAM_ALLIANCE].push_back(dungeon->ID)",
    "LfgDungeons[TEAM_HORDE].push_back(dungeon->ID)",
]
for anchor in required:
    assert anchor in patch, anchor
assert "new WorldPacket(CMSG_LFG_JOIN)" not in seed_patch
assert "+        if (dungeon->TypeID != lfg::LFG_TYPE_DUNGEON && dungeon->TypeID != lfg::LFG_TYPE_HEROIC)" in compatible_types_patch
assert "list.size() >= 51" not in patch
assert "mod-playerbots-autonomous-lfg-seed.patch" in setup
assert "mod-playerbots-autonomous-lfg-compatible-types.patch" in setup
assert "mod-playerbots-autonomous-lfg-packet-cap.patch" in setup
print("PASS autonomous LFG seed: authoritative catalog; native eligibility retained; packet choices capped at 50")
