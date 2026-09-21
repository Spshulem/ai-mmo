from pathlib import Path

root = Path(__file__).resolve().parents[1]
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()
scaler = (root / "sidecar/scripts/scale-living-population.ts").read_text()
linker = (root / "sidecar/scripts/link-native-souls.ts").read_text()
native_cohort = (root / "sidecar/src/living-world/native-cohort.ts").read_text()
example = (root / ".env.example").read_text()
compose = (root / "runtime/docker-compose.override.yml").read_text()
chat_runtime = (root / "lua/scripts/01_chat_runtime.lua").read_text()
population_scripts = [
    path.read_text()
    for path in (root / "lua/scripts").glob("*.lua")
]

assert "BOT_MAX > 3000" in setup
assert 'source "$PROJECT_ROOT/.env"' in setup
assert "BOT_ACCOUNTS > 300" in setup
assert "BOT_MAX > BOT_ACCOUNTS * 10" in setup
assert 'RandomBotMinLevelChance" "0.02"' in setup
assert 'RandomBotMaxLevelChance" "0.15"' in setup
assert 'RandomClassSpecProb.2.0" "45"' in setup
assert 'RandomClassSpecProb.5.2" "20"' in setup
assert 'RandomClassSpecProb.7.2" "50"' in setup
assert 'RandomClassSpecProb.11.2" "45"' in setup
assert "--target-embodied=" in scaler
assert "target - existing - reusable" in scaler
assert "SOUL_LINK_MAX_NEW must be 0..3000" in linker
assert "account count must be 1..300" in native_cohort
assert "LIVING_EMBODIED_TARGET=" in example
assert "AIMMO_PLAYER_LIMIT=3200" in example
assert 'AC_PLAYER_LIMIT: "${AIMMO_PLAYER_LIMIT:-3200}"' in compose
assert 'cpu_shares: ${AI_MMO_WORLD_CPU_SHARES:-2048}' in compose
assert "R.MAX_PLAYERS = 3200" in chat_runtime
assert "R.SCAN_WINDOW = 1200" in chat_runtime
assert not any("math.min(#players,1200)" in source for source in population_scripts)
assert not any("math.min(#world,1200)" in source for source in population_scripts)

print("3,000-soul population configuration contract passed")
