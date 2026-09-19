from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[1]


class LfgTankMovementTest(unittest.TestCase):
    def test_selected_bot_only_tank_restores_local_grind(self):
        patch = (ROOT / "runtime/patches/mod-playerbots-lfg-tank-movement.patch").read_text()
        setup = (ROOT / "scripts/setup-playerbots-runtime.sh").read_text()
        self.assertIn("bool delegatedBotOnlyTank = false;", patch)
        self.assertIn("delegatedBotOnlyTank = botOnlyTank != nullptr;", patch)
        self.assertIn('if (delegatedBotOnlyTank) ChangeStrategy("+grind", BOT_STATE_NON_COMBAT);', patch)
        upgrade = (ROOT / "runtime/patches/mod-playerbots-lfg-masterless-tank-movement.patch").read_text()
        self.assertIn('delegatedBotOnlyTank && !HasStrategy("grind", BOT_STATE_NON_COMBAT)', upgrade)
        self.assertIn('             }\n+            if (delegatedBotOnlyTank', upgrade)
        self.assertNotIn("move random", patch)
        self.assertNotIn("Teleport", patch)
        self.assertIn("mod-playerbots-lfg-tank-movement.patch", setup)
        self.assertIn("mod-playerbots-lfg-masterless-tank-movement.patch", setup)
        self.assertIn("'bool delegatedBotOnlyTank = false;'", setup)
        self.assertIn('if ! grep -Fq "stable 1/4 cohort"', setup)
        self.assertLess(setup.index('if ! grep -Fq "stable 1/4 cohort"'), setup.index("mod-playerbots-lfg-tank-seed.patch"))


if __name__ == "__main__":
    unittest.main()
