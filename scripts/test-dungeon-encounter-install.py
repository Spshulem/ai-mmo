"""Installation/scheduling invariants; not native gameplay certification."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
setup=(root/'scripts/setup-playerbots-runtime.sh').read_text()
completion=setup[setup.index('apply_once_complete "$RUNTIME" "$PROJECT_ROOT/runtime/patches/azerothcore-spell-completion.patch"'):]
completion=completion[:completion.index('\napply_once')]
for marker in ['#include "AiMmoSpellCompletion.h"', 'ObserveAiMmoCompletion()',
               'std::shared_ptr<AiMmoSpellCompletion> m_aiMmoCompletion;', 'm_aiMmoCompletion->Complete(ok);']:
    assert marker in completion,marker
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
for absent in ['ObjectAccessor::FindPlayer','CastSpell(','MovePoint(','JoinLFG(','GetPlayerSpecTabs(']:
    assert absent not in native,absent
assert 'p->soulEncounterMail.BeginMelee' in native
assert 'p->AttackerStateUpdate(target,BASE_ATTACK)' in native
assert 'p->AttackStop();' in native
assert 'AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED' in native
assert 'path.GetPathType()==PATHFIND_NORMAL' in native
assert 'p->soulEncounterMail.BeginApproach' in native
assert 'move.MovebyPath(path.GetPath())' in native
approach=(root/'runtime/patches/azerothcore-dungeon-encounter-approach.patch').read_text()
assert 'UpdateApproachMovement(this);\n     UpdateSplineMovement(p_time);' in approach
scope=(root/'runtime/native/AiMmoDungeonEncounterImpact.h').read_text()
assert 'p->soulEncounterMail.ApproachCurrent' in scope
assert 'p->GetMotionMaster()->Clear(false);p->StopMoving();p->soulEncounterMail.FinishApproach();' in scope
cast=(root/'runtime/native/AiMmoDungeonEncounterCastNative.h').read_text()
spell=(root/'runtime/native/AiMmoDungeonEncounterSpell.h').read_text()
assert 'if(!e.IsEffect())continue;' in spell
assert 'SPELL_EFFECT_NONE' not in spell
assert 'TARGET_NONE' not in spell
assert 'group->GetFirstMember()' in spell and 'if(++scanned>5)return nullptr;' in spell
assert 'GetMap()->GetPlayer(' not in spell and 'ObjectAccessor::' not in spell
assert 'new Spell(p,info,TRIGGERED_NONE)' in cast
assert 'p->GetPower(Powers(info->PowerType))' in cast
assert cast.index('BindSoulDungeonCastAction')<cast.index('spell->prepare(&targets)')
for required in ['HasSpell(info->Id)','IsInSpec(p->GetActiveSpec())','SPELL_EFFECT_HEAL','SPELL_EFFECT_SCHOOL_DAMAGE',
                 'e.TargetB.GetTarget()!=Targets(0)','CastEffectCurrent','CurrentEncounterScope','ScopedCastImpact']:
    assert required in spell,required
assert 'GetSoulDungeonCastAction()==c->id' in cast
assert 'UpdateCastAction(this)' in (root/'runtime/patches/azerothcore-dungeon-encounter-cast.patch').read_text()
defeat=(root/'runtime/native/AiMmoDungeonEncounterDefeatNative.h').read_text()
for required in ['!target->IsAlive()', 'victim->IsAlive()', 'CurrentEncounterScope(p,view->request)',
                 'spell->GetSoulDungeonCastAction()!=cast->id', 'AllowsMeleeImpact(p,target)',
                 'RecordNativeDefeat', 'AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED']:
    assert required in defeat,required
assert 'Unit::Kill(' not in defeat and 'setDeathState(' not in defeat
assert 'ScopedNativeDefeat soulNativeDefeat(killer, victim, attackType, spellProto, spell);' in (root/'runtime/patches/azerothcore-dungeon-encounter-defeat.patch').read_text()
assert 'azerothcore-dungeon-encounter-defeat.patch' in setup
bridge=(root/'runtime/native/AiMmoDungeonEncounterLua.h').read_text()
assert 'native_unit_kill_action' in bridge and 'target_defeat_observed' in bridge
loot=bridge[bridge.index('inline void PushSoulDungeonLootObservation'):bridge.index('inline int BindSoulDungeonEncounterActor')]
for required in ['now-defeat.observed>30000','NativeBoot()!=r.boot','GetCreature(ObjectGuid(r.targetGuid))',
                 'corpse->IsAlive()','p->isAllowedToLoot(corpse)','item.AllowedForPlayer',
                 'item.is_blocked','custody_observed','inventory_capacity_verified']:
    assert required in loot,required
for forbidden in ['FillLoot(', 'LootItemInSlot(', 'SendLoot(', 'StoreItem(', 'AddItem(', 'Roll(', 'CastSpell(']:
    assert forbidden not in loot,forbidden
assert 'lua_pushboolean(L,false);lua_setfield(L,-2,"gameplay_completion_observed")' in bridge
assert 'mod-ale-dungeon-loot-read.patch' in setup
assert '{ "ReadSoulDungeonLoot", &LuaPlayer::ReadSoulDungeonLoot }' in (root/'runtime/patches/mod-ale-dungeon-loot-read.patch').read_text()
read=bridge[bridge.index('inline int ReadSoulDungeonLoot'):bridge.index('inline bool DecodeSoulEncounter')]
assert 'ReadNativeDefeat()' in read and 'if(!available){lua_pop(L,1);lua_pushnil(L);return 1;}' in read
assert 'member_character_guids' in read and 'own->lease' in read
for header in ['AiMmoDungeonLoot','AiMmoDungeonLootReplay','AiMmoDungeonLootConsent','AiMmoDungeonLootNative','AiMmoDungeonLootLua']:
    assert header in setup,header
assert 'azerothcore-dungeon-loot-custody.patch' in setup and 'mod-ale-dungeon-loot-execution.patch' in setup
assert native.index('AiMmoDungeonLoot::Pulse(ai)')<native.index('auto snapshot=OwnSnapshot')
motor=(root/'runtime/native/AiMmoDungeonLootNative.h').read_text()
assert motor.count('HandleAutostoreLootItemOpcode(packet)')==1
assert 'packet<<uint8(r.slot)' in motor and 'Scope(p,r,true)' in motor
for forbidden in ['HandleLootMoneyOpcode','HandleLootMasterGiveOpcode','StoreNewItem(', 'AddItem(', 'LootItemInSlot(']:
    assert forbidden not in motor,forbidden
hook=(root/'runtime/patches/azerothcore-dungeon-loot-custody.patch').read_text()
assert 'newitem && soulLootOwner && soulLootActor' in hook and 'GetLootGUID().GetRawValue(), lootSlot' in hook
assert '[[ -L "$RUNTIME/env/dist/logs" ]]' in setup
assert '[[ ! -O "$RUNTIME/env/dist/logs" ]]' in setup
assert 'chmod go-w "$RUNTIME/env/dist/logs"' in setup
impact=(root/'runtime/patches/azerothcore-dungeon-encounter-impact.patch').read_text()
for required in ['AllowsMeleeImpact(attacker, victim)','attType != BASE_ATTACK || extra',
                 'damagetype != DIRECT_DAMAGE || spellProto','GuardedOwner(healer)',
                 'DoAllEffectOnTarget(TargetInfo* target)','DoAllEffectOnTarget(GOTargetInfo* target)',
                 'DoAllEffectOnTarget(ItemTargetInfo* target)','SPELL_FAILED_DONT_REPORT']:
    assert required in impact
for patch in ['azerothcore-dungeon-encounter-mailbox.patch','mod-playerbots-dungeon-encounter-mailbox.patch',
              'mod-ale-dungeon-encounter-mailbox.patch']:
    assert f'apply_once_complete' in setup[:setup.index(patch)]
print('Encounter native owner-thread installation, exact target and recovery ordering PASS; not execution')
