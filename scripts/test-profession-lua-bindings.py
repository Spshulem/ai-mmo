#!/usr/bin/env python3
"""Read-only contract check against the actual pinned runtime, not Lua doubles."""
import pathlib
import re
import sys

core=pathlib.Path(sys.argv[1])
ale=core/'modules/mod-ale/src/LuaEngine'
bindings=(ale/'LuaFunctions.cpp').read_text()
for method in ('IsAlive','IsInCombat','IsMoving','IsCasting','HasUnitState','GetGroup'):
    assert re.search(r'^\s*\{\s*"'+method+r'"\s*,\s*&Lua(?:Unit|Player)::'+method+r'\s*\}',bindings,re.M),method+' is not registered'
defines=(core/'src/server/game/Entities/Unit/UnitDefines.h').read_text()
match=re.search(r'\bUNIT_STATE_IN_FLIGHT\s*=\s*(0x[0-9a-fA-F]+)',defines)
assert match and int(match.group(1),16)==0x100,'flight state flag changed'
unit=(core/'src/server/game/Entities/Unit/Unit.h').read_text()
assert re.search(r'bool\s+IsInFlight\(\)\s+const\s*\{\s*return HasUnitState\(UNIT_STATE_IN_FLIGHT\);',unit),'native flight semantics changed'
methods=(ale/'methods/UnitMethods.h').read_text()
assert re.search(r'int HasUnitState\([^}]+unit->HasUnitState\(state\)',methods),'Lua state semantics changed'
print('PASS: pinned ALE profession methods and exact native flight-state semantics')
