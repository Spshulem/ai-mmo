from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LfgLockAwareSelectionTest(unittest.TestCase):
    def test_selector_filters_native_locks_before_packet_cap(self):
        patch = (ROOT / "runtime/patches/mod-playerbots-lfg-lock-aware-selection.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn("GetLockedDungeons(bot->GetGUID())", patch)
        self.assertIn("(lock->first & 0x00FFFFFF) == dungeon->ID", patch)
        self.assertIn("if (nativeLocked)", patch)
        self.assertIn("mod-playerbots-lfg-lock-aware-selection.patch", setup)
        self.assertLess(
            setup.index("mod-playerbots-autonomous-lfg-packet-cap.patch"),
            setup.index("mod-playerbots-lfg-lock-aware-selection.patch"),
        )
        self.assertNotIn("erase", patch)
        self.assertNotIn("LFG_LOCKSTATUS_", patch)


if __name__ == "__main__":
    unittest.main()
