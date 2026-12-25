from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
source = (root / 'runtime/native/AiMmoDungeonObservationLua.h').read_text()
for forbidden in ('QueuePacket(', 'JoinLfg(', 'JoinLFG(', 'InitTalents', 'ResetStrategies(', 'SetLeader(', 'DoAction('):
    assert forbidden not in source, forbidden
assert 'AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter())' in source
assert 'SoulDungeonRoleReader(ai).Read()' in source
assert 'sLFGDungeonStore.LookupEntry(6)' in source and 'dungeon->MapID != 36' in source
assert 'GetLockedDungeons(p->GetGUID())' in source
assert 'flag("execution_available", false)' in source
instance = source.split('inline int ReadSoulDungeonInstanceObservation',1)[1]
for required in ('p->GetMapId()!=36', '!p->GetInstanceId()', 'group->GetMembersCount()!=5',
                 'group->GetMemberSlots()', 'member.guid.IsPlayer()',
                 'AiMmoContinuousDuel::Selected(member.guid.GetCounter())',
                 'roster.size()!=5', 'roster.count(p->GetGUID().GetCounter())',
                 'number("instance_id",p->GetInstanceId())', 'number("group_guid",group->GetGUID().GetCounter())',
                 'flag("encounter_authority_available",false)', 'flag("gameplay_completion_observed",false)'):
    assert required in instance, required
for forbidden in ('FindPlayer(', 'GetSource()', 'ObjectAccessor::', 'TeleportTo(', 'SetData(', 'SetBossState('):
    assert forbidden not in instance, forbidden
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
target_observer=source.split('inline int ReadSoulDungeonEncounterObservation',1)[1]
for required in ('ReadSoulDungeonInstanceObservation(L,p)', 'ALE::CHECKOBJ<Creature>(L,2)',
                 'target->GetMap()!=p->GetMap()', 'p->InSamePhase(target)', 'p->IsHostileTo(target)',
                 'p->IsValidAttackTarget(target)', 'p->GetDistance(target)>60.0f', 'p->IsWithinLOSInMap(target)',
                 'target->GetGUID().GetRawValue()', 'std::setw(16)', 'lua_pushstring(L,guid.str().c_str())'):
    assert required in target_observer, required
assert 'lua_pushnumber(L,target->GetGUID()' not in target_observer
for required in ('sObjectMgr->GetDungeonEncounterList(36, Difficulty(0))', 'script->GetCompletedEncounterMask()',
                 'p->soulDungeonMail.Read()', 'prepared->phase != "preparation_ended"',
                 'originalRoster != roster', 'own->generation != p->soulChatAuthority.Generation()',
                 'AiMmoDungeonProgress::Validate', '"run_progress"', '"preparation_lease_id"'):
    assert required in instance, required
assert 'SaveData(' not in instance and 'SetCompletedEncountersMask(' not in instance
assert setup.index('mod-ale-gathering-observation.patch') < setup.index('mod-ale-dungeon-observation.patch')
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-observation-install-') as directory:
    work = Path(directory)
    target = work / 'src/LuaEngine/LuaFunctions.cpp'
    target.parent.mkdir(parents=True)
    target.write_text('#include "AiMmoGatheringObservationLua.h"\n'
                      '    { "ReadSoulGatheringObservation", &LuaPlayer::ReadSoulGatheringObservation },\n')
    patch = root / 'runtime/patches/mod-ale-dungeon-observation.patch'
    subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, check=True)
    subprocess.run(['git', 'apply', str(patch)], cwd=work, check=True)
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonObservation') == 1
    subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=work, check=True)
    upgrade=root / 'runtime/patches/mod-ale-dungeon-instance-observation.patch'
    subprocess.run(['git','apply','--check',str(upgrade)],cwd=work,check=True)
    subprocess.run(['git','apply',str(upgrade)],cwd=work,check=True)
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonInstanceObservation')==1
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonObservation')==1
    subprocess.run(['git','apply','--reverse','--check',str(upgrade)],cwd=work,check=True)
    encounter=root / 'runtime/patches/mod-ale-dungeon-encounter-observation.patch'
    subprocess.run(['git','apply','--check',str(encounter)],cwd=work,check=True)
    subprocess.run(['git','apply',str(encounter)],cwd=work,check=True)
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonEncounterObservation')==1
    assert target.read_text().count('&LuaPlayer::ReadSoulDungeonInstanceObservation')==1
    subprocess.run(['git','apply','--reverse','--check',str(encounter)],cwd=work,check=True)
print('Read-only native dungeon role/catalog/lock observation and install binding PASS')
