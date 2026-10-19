#pragma once
#include "AiMmoDungeonRole.h"
#include "AiMmoDungeonProposal.h"
#include "Group.h"
#include "Creature.h"
#include "InstanceScript.h"
#include "ObjectMgr.h"
#include "AiMmoDungeonProgress.h"
#include <iomanip>
#include <sstream>
#include <set>

namespace LuaPlayer
{
// GetRoles reads the existing native spec. Never call JoinLFG here: that path
// initializes untouched builds and submits packets, neither of which is an
// observation. The existing fixed native cohort selector bounds these facts.
using SoulDungeonRoleReader = AiMmoDungeonAuthority::SoulDungeonRoleReader;
inline int ReadSoulDungeonObservation(lua_State* L, Player* p)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() ||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()) ||
        !p->GetSession() || !p->GetSession()->IsBot() || !p->IsInWorld())
    { lua_pushnil(L); return 1; }
    // Exact first certification content, not a random or multi-content queue.
    auto const* dungeon = sLFGDungeonStore.LookupEntry(6);
    if (!dungeon || dungeon->MapID != 36 || dungeon->Difficulty != 0 ||
        dungeon->TypeID != lfg::LFG_TYPE_DUNGEON)
    { lua_pushnil(L); return 1; }
    uint32 const role = SoulDungeonRoleReader(ai).Read();
    char const* roleName = role == lfg::PLAYER_ROLE_TANK ? "tank" :
        role == lfg::PLAYER_ROLE_HEALER ? "healer" :
        role == lfg::PLAYER_ROLE_DAMAGE ? "damage" : "unknown";
    auto tabs = AiFactory::GetPlayerSpecTabs(p);
    uint32 const points = tabs[0] + tabs[1] + tabs[2];
    bool locked = false;
    for (auto const& lock : sLFGMgr->GetLockedDungeons(p->GetGUID()))
        if ((lock.first & 0x00FFFFFF) == dungeon->ID) { locked = true; break; }
    auto const* quest = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    bool const idle = p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) &&
        !p->GetGroup() && !p->InBattleground() && !p->InBattlegroundQueue() &&
        !p->GetTradeData() && !p->GetLootGUID() && !p->IsInFlight() && !p->IsBeingTeleported() &&
        p->GetMap() && !p->GetMap()->IsDungeon() && p->GetSession()->GetPacketQueue().empty() &&
        sLFGMgr->GetState(p->GetGUID()) == lfg::LFG_STATE_NONE && !ai->auctionTravel.Active() &&
        !ai->rendezvousTarget && !ai->reagentTravel.valid && !p->soulDuel.Active() &&
        !p->soulGathering.Active() && (!quest || quest->commitmentId.empty());
    lua_newtable(L);
    auto number = [L](char const* key, uint64 value) { lua_pushnumber(L, value); lua_setfield(L, -2, key); };
    auto flag = [L](char const* key, bool value) { lua_pushboolean(L, value); lua_setfield(L, -2, key); };
    number("character_guid", p->GetGUID().GetCounter());
    number("native_generation", p->soulChatAuthority.Generation());
    number("dungeon_id", dungeon->ID); number("dungeon_map_id", dungeon->MapID);
    number("level", p->GetLevel()); number("minimum_level", dungeon->MinLevel); number("maximum_level", dungeon->MaxLevel);
    number("team_id", p->GetTeamId()); number("talent_points", points);
    lua_pushstring(L, roleName); lua_setfield(L, -2, "native_role");
    flag("level_in_catalog_range", p->GetLevel() >= dungeon->MinLevel && p->GetLevel() <= dungeon->MaxLevel);
    flag("native_lock_present", locked); flag("idle_for_lfg", idle);
    flag("execution_available", false);
    lua_pushstring(L, "native_lfg_readiness"); lua_setfield(L, -2, "evidence_source");
    return 1;
}

// Own native instance facts only. Group membership is not independent consent,
// peer co-location, encounter authority or a completed dungeon. No peer Player
// lookup or retained pointers are needed to read the exact roster identities.
inline int ReadSoulDungeonInstanceObservation(lua_State* L, Player* p)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    auto* group = p ? p->GetGroup() : nullptr;
    if (!ai || ai->IsRealPlayer() || ai->HasRealPlayerMaster() ||
        !AiMmoContinuousDuel::Selected(p->GetGUID().GetCounter()) ||
        !p->GetSession() || !p->GetSession()->IsBot() || !p->IsInWorld() ||
        p->IsDuringRemoveFromWorld() || p->IsBeingTeleported() ||
        !p->GetMap() || !p->GetMap()->IsDungeon() || p->GetMapId()!=36 || !p->GetInstanceId() ||
        !group || !group->isLFGGroup() || group->isRaidGroup() || group->isBGGroup() ||
        group->isBFGroup() || group->GetMembersCount()!=5 ||
        sLFGMgr->GetDungeonMapId(group->GetGUID())!=36)
    { lua_pushnil(L); return 1; }
    std::set<uint32> roster;
    for (auto const& member : group->GetMemberSlots()) {
        if (!member.guid.IsPlayer() || !AiMmoContinuousDuel::Selected(member.guid.GetCounter()) ||
            !roster.insert(member.guid.GetCounter()).second)
        { lua_pushnil(L); return 1; }
    }
    if (roster.size()!=5 || !roster.count(p->GetGUID().GetCounter()) ||
        !p->soulChatAuthority.Generation() || !p->GetPhaseMask())
    { lua_pushnil(L); return 1; }
    uint32 const role=SoulDungeonRoleReader(ai).Read();
    char const* roleName=role==lfg::PLAYER_ROLE_TANK?"tank":role==lfg::PLAYER_ROLE_HEALER?"healer":
        role==lfg::PLAYER_ROLE_DAMAGE?"damage":"unknown";
    lua_newtable(L);
    auto number=[L](char const* key,uint64 value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    auto flag=[L](char const* key,bool value){lua_pushboolean(L,value);lua_setfield(L,-2,key);};
    number("character_guid",p->GetGUID().GetCounter());
    number("native_generation",p->soulChatAuthority.Generation());
    number("dungeon_id",6);number("map_id",36);number("instance_id",p->GetInstanceId());
    number("group_guid",group->GetGUID().GetCounter());number("actor_phase_mask",p->GetPhaseMask());
    lua_newtable(L);int index=1;
    for (auto body:roster){lua_pushnumber(L,body);lua_rawseti(L,-2,index++);}
    lua_setfield(L,-2,"member_character_guids");
    lua_pushstring(L,roleName);lua_setfield(L,-2,"native_role");
    flag("alive",p->IsAlive());flag("in_combat",p->IsInCombat());
    flag("encounter_authority_available",false);flag("gameplay_completion_observed",false);
    lua_pushstring(L,"native_dungeon_instance_membership");lua_setfield(L,-2,"evidence_source");
    // Preserve the original native preparation provenance after its authority
    // has ended. Never re-admit/revoke/extend anything from this read. Each body
    // must observe its own entry; a roster is not proof of peer presence.
    auto prepared = p->soulDungeonMail.Read();
    auto* script = p->GetInstanceScript();
    auto const* entries = sObjectMgr->GetDungeonEncounterList(36, Difficulty(0));
    if (!prepared || prepared->phase != "preparation_ended" || prepared->cancel ||
        prepared->reason != "formed_group_or_instance_observed" || !prepared->queuedAt ||
        prepared->observed < prepared->queuedAt || prepared->observed >= prepared->request.expires ||
        prepared->request.body != p->GetGUID().GetCounter() || prepared->request.boot != AiMmoDungeonAuthority::NativeBoot() ||
        prepared->request.dungeon != 6 || prepared->request.map != 36 ||
        p->GetMap()->GetDifficulty() != Difficulty(0) || !script || !entries || entries->size() > 32)
        return 1;
    auto const& original = prepared->request;
    std::set<uint32> originalRoster;
    AiMmoDungeonAuthority::Member const* own = nullptr;
    for (auto const& member : original.roster)
    {
        originalRoster.insert(member.body);
        if (member.body == original.body) own = &member;
    }
    if (originalRoster != roster || !own || own->generation != p->soulChatAuthority.Generation()) return 1;
    std::vector<AiMmoDungeonProgress::Encounter> catalog;
    for (auto const* entry : *entries)
    {
        if (!entry || !entry->dbcEntry) return 1;
        catalog.push_back({entry->dbcEntry->id, entry->dbcEntry->encounterIndex,
            uint32(entry->creditType), entry->creditEntry, entry->lastEncounterDungeon});
    }
    auto progress = AiMmoDungeonProgress::Validate(std::move(catalog), script->GetCompletedEncounterMask());
    if (!progress) return 1;
    lua_newtable(L);
    auto string=[L](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    string("run_id",original.run);string("dispatch_id",original.dispatch);string("boot_id",original.boot);
    string("preparation_lease_id",own->lease);
    number("preparation_expires_at_ms",original.expires);number("queued_at_ms",prepared->queuedAt);
    number("preparation_ended_at_ms",prepared->observed);number("observed_at_ms",AiMmoContinuousDuel::Now());
    number("difficulty",0);number("required_mask",progress->requiredMask);
    number("final_mask",progress->finalMask);number("completed_mask",progress->completedMask);
    string("evidence_source","native_loaded_encounter_catalog_and_mask");
    flag("execution_available",false);
    lua_newtable(L);int encounterIndex=1;
    for (auto const& entry : progress->encounters)
    {
        lua_newtable(L);number("encounter_id",entry.id);number("encounter_index",entry.index);
        number("credit_type",entry.creditType);number("credit_entry",entry.creditEntry);
        number("last_encounter_dungeon",entry.lastDungeon);lua_rawseti(L,-2,encounterIndex++);
    }
    lua_setfield(L,-2,"encounters");lua_setfield(L,-2,"run_progress");
    return 1;
}

// Read-only exact hostile target, never authority. Keep all uint64 GUID bits.
inline int ReadSoulDungeonEncounterObservation(lua_State* L, Player* p)
{
    ReadSoulDungeonInstanceObservation(L,p);
    if (lua_isnil(L,-1)) return 1;
    auto* target=ALE::CHECKOBJ<Creature>(L,2);
    uint32 const role=SoulDungeonRoleReader(GET_PLAYERBOT_AI(p)).Read();
    if (!p->IsAlive() || p->IsInCombat() || p->IsNonMeleeSpellCast(false) ||
        p->InBattlegroundQueue() || p->GetTradeData() || p->GetLootGUID() || p->IsInFlight() ||
        (role!=lfg::PLAYER_ROLE_TANK && role!=lfg::PLAYER_ROLE_HEALER && role!=lfg::PLAYER_ROLE_DAMAGE) ||
        !target || !target->IsInWorld() || !target->IsAlive() || target->IsPet() ||
        !target->GetOwnerGUID().IsEmpty() || !target->GetCharmerGUID().IsEmpty() ||
        target->GetMap()!=p->GetMap() || !p->InSamePhase(target) ||
        !p->IsHostileTo(target) || !p->IsValidAttackTarget(target) ||
        p->GetDistance(target)>60.0f || !p->IsWithinLOSInMap(target) ||
        !target->GetGUID().GetRawValue() || !target->GetEntry() || !target->GetPhaseMask())
    { lua_pop(L,1);lua_pushnil(L);return 1; }
    lua_newtable(L);lua_insert(L,-2);lua_setfield(L,-2,"instance");
    lua_newtable(L);
    std::ostringstream guid;
    guid << std::hex << std::setfill('0') << std::setw(16) << target->GetGUID().GetRawValue();
    lua_pushstring(L,guid.str().c_str());lua_setfield(L,-2,"guid");
    lua_pushnumber(L,target->GetEntry());lua_setfield(L,-2,"entry");
    lua_pushnumber(L,target->GetPhaseMask());lua_setfield(L,-2,"phase_mask");
    lua_pushnumber(L,p->GetDistance(target));lua_setfield(L,-2,"distance_yards");
    for (auto field:{"alive","hostile","attackable"}) {lua_pushboolean(L,true);lua_setfield(L,-2,field);}
    lua_pushstring(L,"native_dungeon_hostile_creature");lua_setfield(L,-2,"evidence_source");
    lua_setfield(L,-2,"target");
    return 1;
}
}
