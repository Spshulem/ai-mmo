"""Installation/scheduling invariants; not native gameplay certification."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
setup=(root/'scripts/setup-playerbots-runtime.sh').read_text()
for filename in ['AiMmoDungeonEncounterAuthority','AiMmoDungeonEncounterMailbox','AiMmoDungeonEncounterGate',
                 'AiMmoDungeonEncounterTransport','AiMmoDungeonEncounterReplay']:
    assert filename in setup
for filename in ['AiMmoDungeonEncounterLua','AiMmoDungeonEncounterNative']:
    assert f'install -m 644 "$PROJECT_ROOT/runtime/native/{filename}.h"' in setup
patch=(root/'runtime/patches/mod-playerbots-dungeon-encounter-mailbox.patch').read_text()
assert '     if (AiMmoInstanceExit::Drive(this)) return;\n+    if (AiMmoDungeonEncounterAuthority::Pulse(this)) return;' in patch
assert '     AiMmoDungeonAuthority::Pulse(this);' not in patch
native=(root/'runtime/native/AiMmoDungeonEncounterNative.h').read_text()
assert 'ai->instanceExit.Active()' in native
assert 'return Enabled()&&!ai->IsRealPlayer()&&!ai->HasRealPlayerMaster()' in native
assert 'GetCreature(ObjectGuid(r.targetGuid))' in native
for absent in ['ObjectAccessor::FindPlayer','Attack(','CastSpell(','MovePoint(','JoinLFG(','GetPlayerSpecTabs(']:
    assert absent not in native,absent
for patch in ['azerothcore-dungeon-encounter-mailbox.patch','mod-playerbots-dungeon-encounter-mailbox.patch',
              'mod-ale-dungeon-encounter-mailbox.patch']:
    assert f'apply_once_complete' in setup[:setup.index(patch)]
print('Encounter native owner-thread installation, exact target and recovery ordering PASS; not execution')
