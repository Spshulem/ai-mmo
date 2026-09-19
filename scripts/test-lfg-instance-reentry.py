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


if __name__ == "__main__":
    unittest.main()
