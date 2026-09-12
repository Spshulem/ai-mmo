"""Static contract for fail-closed ALE stale timer handling."""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
patch = (root / "runtime/patches/mod-ale-stale-timer-guard.patch").read_text()
setup = (root / "scripts/setup-playerbots-runtime.sh").read_text()

for anchor in (
    "bool OnTimedEvent",
    "lua_isfunction(L, -1)",
    "Dropping stale timed event",
    "luaEvent->SetState(LUAEVENT_STATE_ERASE)",
    "eventMap.erase(luaEvent->funcRef)",
    "lua_settop(L, base - 1)",
):
    assert anchor in patch, anchor

assert "+        ASSERT(false)" not in patch
assert "mod-ale-stale-timer-guard.patch" in setup
print("PASS ALE stale timer guard: invalid callbacks are dropped once without restart or double-unref")
