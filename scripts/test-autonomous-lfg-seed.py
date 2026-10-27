"""Static contract for the Playerbots autonomous-LFG bootstrap patch."""
from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
seed_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-seed.patch").read_text()
compatible_types_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-compatible-types.patch").read_text()
cap_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-packet-cap.patch").read_text()
cadence_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-cadence.patch").read_text()
telemetry_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-telemetry.patch").read_text()
session_telemetry_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-session-telemetry.patch").read_text()
playerbot_telemetry_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-playerbot-telemetry.patch").read_text()
deduplicate_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-deduplicate.patch").read_text()
fast_match_patch = (root / "runtime/patches/azerothcore-lfg-solo-fast-match.patch").read_text()
proposal_patch = (root / "runtime/patches/mod-playerbots-autonomous-lfg-proposals.patch").read_text()
update_time_patch = (root / "runtime/patches/azerothcore-update-time-thread-safety.patch").read_text()
patch = seed_patch + compatible_types_patch + cap_patch + cadence_patch + telemetry_patch + session_telemetry_patch + playerbot_telemetry_patch
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()

for patch_path in [
    root / "runtime/patches/mod-playerbots-autonomous-lfg-seed.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-compatible-types.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-deduplicate.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-packet-cap.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-cadence.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-telemetry.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-session-telemetry.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-playerbot-telemetry.patch",
    root / "runtime/patches/azerothcore-lfg-solo-fast-match.patch",
    root / "runtime/patches/mod-playerbots-autonomous-lfg-proposals.patch",
    root / "runtime/patches/azerothcore-update-time-thread-safety.patch",
]:
    subprocess.run(["git", "apply", "--numstat", str(patch_path)], check=True, capture_output=True, text=True)

required = [
    "sLFGDungeonStore.GetNumRows()",
    "sLFGDungeonStore.LookupEntry(i)",
    "lfg::LFG_TYPE_DUNGEON",
    "lfg::LFG_TYPE_HEROIC",
    "if (list.size() >= 50)",
    'TriggerNode("often", { NextAction("lfg join", relevance) })',
    "LfgDungeons[TEAM_ALLIANCE].push_back(dungeon->ID)",
    "LfgDungeons[TEAM_HORDE].push_back(dungeon->ID)",
    "sLFGMgr->GetState(player->GetGUID())",
    "LFG authoritative state: tracked={}",
    "GetPlayerBotsBegin()",
    "Synthetic Playerbots live in PlayerbotHolder rather than WorldSessionMgr",
]
for anchor in required:
    assert anchor in patch, anchor
assert "new WorldPacket(CMSG_LFG_JOIN)" not in seed_patch
assert "+        if (dungeon->TypeID != lfg::LFG_TYPE_DUNGEON && dungeon->TypeID != lfg::LFG_TYPE_HEROIC)" in compatible_types_patch
assert "list.size() >= 51" not in patch
assert "mod-playerbots-autonomous-lfg-seed.patch" in setup
assert "mod-playerbots-autonomous-lfg-compatible-types.patch" in setup
assert "mod-playerbots-autonomous-lfg-packet-cap.patch" in setup
assert "mod-playerbots-autonomous-lfg-cadence.patch" in setup
assert "mod-playerbots-autonomous-lfg-telemetry.patch" in setup
assert "mod-playerbots-autonomous-lfg-session-telemetry.patch" in setup
assert "mod-playerbots-autonomous-lfg-playerbot-telemetry.patch" in setup
assert "mod-playerbots-autonomous-lfg-deduplicate.patch" in setup
assert "azerothcore-lfg-solo-fast-match.patch" in setup
assert 'std::getenv("AI_MMO_LFG_FAST_MATCH")' in fast_match_patch
assert 'std::getenv("AI_MMO_ALLOW_BOT_ONLY_LFG")' in proposal_patch
assert "liveBotCount == MAXGROUPSIZE" in proposal_patch
assert "std::recursive_mutex updateTimeMutex;" in update_time_patch
assert "std::lock_guard<std::recursive_mutex> lock(updateTimeMutex);" in update_time_patch
assert "azerothcore-update-time-thread-safety.patch" in setup
assert "CheckCompatibility(" in fast_match_patch
assert "LFG_COMPATIBLES_MATCH" in fast_match_patch
assert "do not feed this autonomous solo cohort" in fast_match_patch
assert "AddProposal(" not in fast_match_patch, "fast finder must retain the authoritative proposal path"
assert "Teleport" not in fast_match_patch, "fast finder must not bypass native dungeon teleport"
compose = (root / "runtime/docker-compose.override.yml").read_text()
assert 'AI_MMO_LFG_FAST_MATCH: "${AI_MMO_LFG_FAST_MATCH:-1}"' in compose
assert "LFG_TYPE_RANDOM" in deduplicate_patch
assert '"An autonomous realm may have no human already in LFG"' in setup
assert '"Synthetic Playerbots live in PlayerbotHolder rather than WorldSessionMgr"' in setup
assert "if ! grep -Fq 'Synthetic Playerbots live in PlayerbotHolder rather than WorldSessionMgr'" in setup
assert "character names" in telemetry_patch
print("PASS autonomous LFG seed: idempotent compatible catalog and Playerbot state telemetry; native eligibility retained; packet choices capped at 50")
