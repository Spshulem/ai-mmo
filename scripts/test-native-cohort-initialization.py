from pathlib import Path
import subprocess

root = Path(__file__).resolve().parents[1]
patch = root / "runtime/patches/mod-playerbots-native-cohort-initialization.patch"
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
source = patch.read_text()
community_policy = (root / "runtime/community-policy.override.yml").read_text()

assert "ai_mmo_initialize" in source
assert "RandomizeFirst(bot);" in source
assert "SetEventValue(botId, \"ai_mmo_initialize\", 0, 0);" in source
assert source.index("RandomizeFirst(bot);") < source.index("SetEventValue(botId, \"ai_mmo_initialize\", 0, 0);")
assert "engine-created bodies" in source
assert "mod-playerbots-native-cohort-initialization.patch" in setup
assert setup.index("mod-playerbots-preserve-progress.patch") < setup.index("mod-playerbots-native-cohort-initialization.patch")
assert 'AC_AI_PLAYERBOT_PRESERVE_CHARACTER_PROGRESS: "1"' in community_policy
subprocess.run(["git", "apply", "--numstat", str(patch)], cwd=root, check=True, capture_output=True, text=True)

print("native cohort initialization patch contract passed")
