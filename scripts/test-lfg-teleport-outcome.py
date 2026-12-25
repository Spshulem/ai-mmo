from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LfgTeleportOutcomeTest(unittest.TestCase):
    def test_native_receipts_cover_invalid_group_denials_and_admission(self):
        patch = (ROOT / "runtime/patches/azerothcore-lfg-teleport-outcome.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn("outcome=denied reason=invalid_dungeon", patch)
        self.assertIn("outcome=denied reason={}", patch)
        self.assertIn("outcome=admitted", patch)
        self.assertIn("azerothcore-lfg-teleport-outcome.patch", setup)
        self.assertNotIn("player->GetName()", patch)
        self.assertNotIn("player->GetGUID()", patch)


if __name__ == "__main__":
    unittest.main()
