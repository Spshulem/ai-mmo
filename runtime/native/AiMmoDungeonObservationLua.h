#pragma once
#include "Playerbots.h"
#include "AiFactory.h"
#include "LfgActions.h"
#include "LFGMgr.h"
#include "DBCStores.h"
#include "AiMmoContinuousDuel.h"

namespace LuaPlayer
{
// GetRoles reads the existing native spec. Never call JoinLFG here: that path
// initializes untouched builds and submits packets, neither of which is an
// observation. The existing fixed native cohort selector bounds these facts.
class SoulDungeonRoleReader : public LfgJoinAction
{
public:
    explicit SoulDungeonRoleReader(PlayerbotAI* ai) : LfgJoinAction(ai) {}
    uint32 Read() { return GetRoles(); }
};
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
}
