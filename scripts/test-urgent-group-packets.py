#!/usr/bin/env python3
"""Static contract for the pinned Playerbots urgent group-packet patch."""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-playerbots-urgent-group-packets.patch").read_text()
direct = (root / "runtime/patches/mod-playerbots-direct-ready-check.patch").read_text()
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
verify = (root / "scripts/verify-playerbot-group-dungeon.sh").read_text()

assert "SMSG_LFG_ROLE_CHECK_UPDATE" in patch
assert "SMSG_LFG_PROPOSAL_UPDATE" in patch
assert "MSG_RAID_READY_CHECK" in patch
assert 'botOutgoingPacketHandlers.AddHandler(MSG_RAID_READY_CHECK, "ready check")' in direct
assert 'botOutgoingPacketHandlers.AddHandler(MSG_RAID_READY_CHECK_FINISHED, "ready check finished")' in direct
assert "MSG_RAID_READY_CHECK_FINISHED" in direct
assert patch.count("SetNextCheckDelay(0)") == 2
assert "HandleRaidReadyCheckOpcode" not in patch, "packet receipt must not bypass ReadyCheckAction"
assert "mod-playerbots-urgent-group-packets.patch" in setup
assert "mod-playerbots-direct-ready-check.patch" in setup
assert "Role checks and proposals have short server-side deadlines" in verify
assert "A ready check is a time-sensitive native group packet" in verify

print("PASS urgent Playerbot group packets remain deterministic and wake only addressed bots")
