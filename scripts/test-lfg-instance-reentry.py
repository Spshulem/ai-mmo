from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LfgInstanceReentryTest(unittest.TestCase):
    def test_same_map_wrong_instance_forces_full_reentry(self):
        patch = (ROOT / "runtime/patches/azerothcore-lfg-instance-reentry.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn("group->GetLeaderGUID() != player->GetGUID()", patch)
        self.assertIn("leader->GetInstanceId() == player->GetInstanceId()", patch)
        self.assertIn("leader->GetInstanceId() != 0", patch)
        self.assertIn("nullptr, seamless", patch)
        self.assertNotIn("TeleportToEntryPoint", patch)
        self.assertNotIn("SetDungeon", patch)
        self.assertIn("azerothcore-lfg-instance-reentry.patch", setup)

    def test_clean_runtime_rendezvous_include_follows_objective_snapshot(self):
        patch = (ROOT / "runtime/patches/mod-playerbots-rendezvous.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn(
            ' #include "AiMmoObjectiveSnapshot.h"\n+#include "AiMmoRendezvousTarget.h"',
            patch,
        )
        tank_patch = (ROOT / "runtime/patches/mod-playerbots-lfg-tank-anchor.patch").read_text()
        self.assertIn(
            '+#include "AiMmoDungeonFormation.h"\n #include "AiMmoObjectiveSnapshot.h"',
            tank_patch,
        )
        self.assertIn(
            '+    if (fromPlayer == bot && type == CHAT_MSG_WHISPER && !rendezvousTarget',
            patch,
        )
        self.assertIn('     // Only native self-issued reagent travel bypasses human-owner security.', patch)
        reagent_patch = (ROOT / "runtime/patches/mod-playerbots-reagent-self-command.patch").read_text()
        self.assertIn('     if (HandleSoulChatCommand(type, text, fromPlayer)) return;', reagent_patch)
        self.assertIn(
            'apply_once_unidiff_zero "$RUNTIME/modules/mod-playerbots" "$PROJECT_ROOT/runtime/patches/mod-playerbots-rendezvous.patch"',
            setup,
        )


if __name__ == "__main__":
    unittest.main()
