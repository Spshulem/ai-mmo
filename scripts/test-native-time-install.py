"""Exact observer wiring, installed headers and no gameplay authority calls."""
from pathlib import Path
import sys
root=Path(sys.argv[1]);source=Path(__file__).resolve().parents[1]
files={
    'src/server/game/Entities/Player/AiMmoContinuousDuel.h':'AiMmoContinuousDuel.h',
    'src/server/game/Spells/AiMmoSpellCompletion.h':'AiMmoSpellCompletion.h',
    'src/server/game/Entities/Player/AiMmoNativeTime.h':'AiMmoNativeTime.h',
    'src/server/game/Entities/Player/AiMmoCoordinationTime.h':'AiMmoCoordinationTime.h',
    'src/server/game/Entities/Player/AiMmoNativeMeleeImpactNative.h':'AiMmoNativeMeleeImpactNative.h',
    'modules/mod-playerbots/src/Bot/AiMmoNativeCombatTimeNative.h':'AiMmoNativeCombatTimeNative.h',
    'modules/mod-playerbots/src/Bot/AiMmoNativeTimeNative.h':'AiMmoNativeTimeNative.h',
    'modules/mod-playerbots/src/Bot/AiMmoNativeFollowTimeNative.h':'AiMmoNativeFollowTimeNative.h',
    'modules/mod-ale/src/LuaEngine/methods/AiMmoNativeTimeLua.h':'AiMmoNativeTimeLua.h'}
for path,name in files.items():
    assert (root/path).read_bytes()==(source/'runtime/native'/name).read_bytes(),path
ai=(root/'modules/mod-playerbots/src/Bot/PlayerbotAI.cpp').read_text()
assert ai.count('AiMmoNativeTime::Pulse(this,elapsed);')==1
assert ai.index('AiMmoNativeTime::Pulse(this,elapsed);')<ai.index('// Handle the AI check delay')
lua=(root/'modules/mod-ale/src/LuaEngine/LuaFunctions.cpp').read_text()
assert lua.count('{ "ReadSoulNativeTime", &LuaPlayer::ReadSoulNativeTime },')==1
observer=(source/'runtime/native/AiMmoNativeTimeNative.h').read_text()
observer+=(source/'runtime/native/AiMmoNativeCombatTimeNative.h').read_text()
observer+=(source/'runtime/native/AiMmoNativeMeleeImpactNative.h').read_text()
observer+=(source/'runtime/native/AiMmoNativeFollowTimeNative.h').read_text()
for forbidden in ['.Admit(','.Active(','.Revoke(','.Retire(','.Drive(','.Execute(','.CastSpell(','.MovePoint(']:
    assert forbidden not in observer,forbidden
assert observer.count('CaptureDuelCast(ai,s);')==1
assert 'cast->AiMmoCreatedSteady()<=p->soulDuel.startedSteady' in observer
assert 'CurrentNativePair(p,peer,s.wall)' in observer
unit=(root/'src/server/game/Entities/Unit/Unit.cpp').read_text()
assert unit.count('auto soulTimeImpact = AiMmoNativeTime::BeforeMeleeDamage(')==1
assert unit.count('AiMmoNativeTime::AfterMeleeDamage(soulTimeImpact, attacker, victim);')==2
begin=unit.index('auto soulTimeImpact = AiMmoNativeTime::BeforeMeleeDamage(')
lethal=unit.index('// lethal timing witness',begin)
normal=unit.index('// nonlethal timing witness',begin)
assert begin<unit.index('Unit::Kill(attacker, victim',begin)<lethal
assert begin<unit.index('victim->ModifyHealth(- (int32)damage);',begin)<normal
print('native time exact install and observation-only checks passed')
