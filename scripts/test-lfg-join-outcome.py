from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LfgJoinOutcomeTest(unittest.TestCase):
    def test_native_receipts_cover_rejection_and_acceptance_without_identity(self):
        patch = (ROOT / "runtime/patches/azerothcore-lfg-join-outcome.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn("join outcome=denied result={}", patch)
        self.assertIn("state={} roles={} dungeon_count={} grouped={}", patch)
        self.assertIn("join outcome=accepted roles={}", patch)
        self.assertIn("azerothcore-lfg-join-outcome.patch", setup)
        added_lines = "\n".join(
            line[1:] for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++")
        )
        self.assertNotIn("GetName", added_lines)
        self.assertNotIn("GetGUID", added_lines)
        self.assertNotIn("comment", added_lines)


if __name__ == "__main__":
    unittest.main()
