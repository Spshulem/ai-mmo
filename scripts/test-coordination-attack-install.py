"""Exact installed health-modification hooks and immutable Spell creation stamp."""
from pathlib import Path
import subprocess
import sys

root=Path(__file__).resolve().parents[1]
runtime=Path(sys.argv[1])
subprocess.run(['git','apply','--reverse','--check',str(root/'runtime/patches/azerothcore-coordination-attack.patch')],cwd=runtime,check=True)
unit=(runtime/'src/server/game/Entities/Unit/Unit.cpp').read_text()
body=unit[unit.index('uint32 Unit::DealDamage('):unit.index('void Unit::CastStop(')]
before='auto soulCoordinationImpact = AiMmoCoordinationAttack::BeforeDamage(attacker, victim, damagetype, cleanDamage, spellProto, damageSpell);'
after='AiMmoCoordinationAttack::AfterDamage(soulCoordinationImpact, attacker, victim);'
assert body.count(before)==1 and body.count(after)==2
assert body.index('// Sparring')<body.index(before)<body.index('if (health <= damage)')
assert ('Unit::Kill(attacker, victim, durabilityLoss, cleanDamage ? cleanDamage->attackType : BASE_ATTACK, spellProto, damageSpell);\n        '+after) in body
assert ('victim->ModifyHealth(- (int32)damage);\n        '+after) in body
assert body.index('if (!damage)')<body.index(before)
assert body.index('CHEAT_GOD')<body.index(before)
assert body.index('damage = health - 1;')<body.index(before)
spell=(runtime/'src/server/game/Spells/Spell.h').read_text()
assert spell.count('uint64 const m_aiMmoCreatedSteady = AiMmoSpellCompletion::ClockNow();')==1
assert spell.count('uint64 AiMmoCreatedSteady() const { return m_aiMmoCreatedSteady; }')==1
for name,target in {'AiMmoCoordinationAttack.h':'src/server/game/Entities/Player',
                    'AiMmoCoordinationAttackNative.h':'src/server/game/Entities/Player',
                    'AiMmoCoordinationAttackLua.h':'modules/mod-ale/src/LuaEngine/methods',
                    'AiMmoSpellCompletion.h':'src/server/game/Spells'}.items():
    assert (root/'runtime/native'/name).read_bytes()==(runtime/target/name).read_bytes()
assert (runtime/'modules/mod-ale/src/LuaEngine/LuaFunctions.cpp').read_text().count('{ "ReadSoulCoordinationAttack",')==1
print('installed original-impact and real Spell construction hooks: PASS (not gameplay certification)')
