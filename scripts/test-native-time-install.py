"""Exact observer wiring, installed headers and no gameplay authority calls."""
from pathlib import Path
import sys
root=Path(sys.argv[1]);source=Path(__file__).resolve().parents[1]
files={
    'src/server/game/Entities/Player/AiMmoContinuousDuel.h':'AiMmoContinuousDuel.h',
    'src/server/game/Spells/AiMmoSpellCompletion.h':'AiMmoSpellCompletion.h',
    'src/server/game/Entities/Player/AiMmoNativeTime.h':'AiMmoNativeTime.h',
    'modules/mod-playerbots/src/Bot/AiMmoNativeTimeNative.h':'AiMmoNativeTimeNative.h',
    'modules/mod-ale/src/LuaEngine/methods/AiMmoNativeTimeLua.h':'AiMmoNativeTimeLua.h'}
for path,name in files.items():
    assert (root/path).read_bytes()==(source/'runtime/native'/name).read_bytes(),path
ai=(root/'modules/mod-playerbots/src/Bot/PlayerbotAI.cpp').read_text()
assert ai.count('AiMmoNativeTime::Pulse(this,elapsed);')==1
assert ai.index('AiMmoNativeTime::Pulse(this,elapsed);')<ai.index('// Handle the AI check delay')
lua=(root/'modules/mod-ale/src/LuaEngine/LuaFunctions.cpp').read_text()
assert lua.count('{ "ReadSoulNativeTime", &LuaPlayer::ReadSoulNativeTime },')==1
observer=(source/'runtime/native/AiMmoNativeTimeNative.h').read_text()
for forbidden in ['.Admit(','.Active(','.Revoke(','.Retire(','.Drive(','.Execute(','.CastSpell(','.MovePoint(']:
    assert forbidden not in observer,forbidden
assert observer.count('CaptureDuelCast(ai,s);')==1
assert 'cast->AiMmoCreatedSteady()<=p->soulDuel.startedSteady' in observer
assert 'CurrentNativePair(p,peer,s.wall)' in observer
print('native time exact install and observation-only checks passed')
