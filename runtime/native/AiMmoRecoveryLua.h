#pragma once
#include "AiMmoSoulAuthority.h"
#include "Playerbots.h"
#include "UseItemAction.h"
#include "UpdateTime.h"
#include "AiMmoInstanceExitNative.h"
#include <chrono>
#include <cmath>
#include <sys/stat.h>

namespace LuaPlayer
{
class SoulRecoveryItem : public UseHearthStone
{
public:
    explicit SoulRecoveryItem(PlayerbotAI* ai) : UseHearthStone(ai) {}
    bool Use(Item* item) { return item && item->GetEntry() == 6948 && UseItemAuto(item); }
};
inline bool SoulRecoveryBody(Player* p)
{
    auto* ai = p ? GET_PLAYERBOT_AI(p) : nullptr;
    return ai && !ai->IsRealPlayer() && p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld();
}
inline bool SoulRecoveryReady(Player* p)
{
    if (!SoulRecoveryBody(p)) return false;
    auto* ai = GET_PLAYERBOT_AI(p);
    auto* item = p->GetItemByEntry(6948);
    auto const* owned = std::get_if<NewRpgInfo::DoQuest>(&ai->rpgInfo.data);
    auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    bool leased = owned && ai->questActivity.Active(now, ai->QuestActivityEligible(),
        owned->questId, p->GetGroup() ? p->GetGroup()->GetGUID().GetCounter() : 0, owned->commitmentId);
    return !ai->auctionTravel.Active() && !ai->instanceExit.Active() && !ai->HasRealPlayerMaster() && !ai->rendezvousTarget && !ai->reagentTravel.valid && !leased &&
        p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() &&
        !p->GetTradeData() && !p->IsInFlight() && !p->IsBeingTeleported() && !p->InBattleground() &&
        !p->InBattlegroundQueue() && p->GetMap() && p->GetMap()->IsDungeon() && p->GetInstanceId() &&
        item && p->CanUseItem(item) == EQUIP_ERR_OK && !p->HasSpellCooldown(8690) &&
        sWorldUpdateTime.GetLastUpdateTime() > 0 && sWorldUpdateTime.GetLastUpdateTime() <= 1000 &&
        sWorldUpdateTime.GetPercentile(95) > 0 && sWorldUpdateTime.GetPercentile(95) <= 1500;
}
inline int ReadSoulRecovery(lua_State* L, Player* p)
{
    if (!SoulRecoveryBody(p)) { lua_pushnil(L); return 1; }
    lua_newtable(L);
    auto number = [&](char const* name, double value) { lua_pushnumber(L, value); lua_setfield(L, -2, name); };
    auto flag = [&](char const* name, bool value) { lua_pushboolean(L, value); lua_setfield(L, -2, name); };
    number("map_id", p->GetMapId()); number("instance_id", p->GetInstanceId());
    number("native_generation", p->soulChatAuthority.Generation());
    number("home_map_id", p->m_homebindMapId);
    flag("in_dungeon", p->GetMap() && p->GetMap()->IsDungeon());
    flag("grouped", p->GetGroup() != nullptr);
    flag("can_return_home", SoulRecoveryReady(p));
    flag("at_home", p->GetMapId() == p->m_homebindMapId && !p->GetInstanceId() &&
        !p->IsBeingTeleported() && p->GetDistance(p->m_homebindX, p->m_homebindY, p->m_homebindZ) < 20.0f);
    auto* ai = GET_PLAYERBOT_AI(p);
    uint32 exit = AiMmoInstanceExit::FindExit(ai);
    if (exit)
    {
        auto const* at = sObjectMgr->GetAreaTrigger(exit);
        auto const* destination = sObjectMgr->GetAreaTriggerTeleport(exit);
        lua_newtable(L);
        number("trigger_id", exit); number("destination_map_id", destination->target_mapId);
        number("distance_yards", p->GetDistance(at->x, at->y, at->z));
        lua_setfield(L, -2, "exit");
    }
    if (!ai->instanceExit.id.empty())
    {
        auto const& receipt = ai->instanceExit;
        lua_newtable(L);
        lua_pushstring(L, receipt.id.c_str()); lua_setfield(L, -2, "lease_id");
        lua_pushstring(L, receipt.phase.c_str()); lua_setfield(L, -2, "phase");
        number("trigger_id", receipt.trigger); number("destination_map_id", receipt.destination);
        lua_setfield(L, -2, "exit_receipt");
    }
    return 1;
}
inline int ExecuteSoulExit(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto map = ALE::CHECKVAL<uint32>(L, 3), instance = ALE::CHECKVAL<uint32>(L, 4);
    auto generation = ALE::CHECKVAL<uint64>(L, 5);
    auto expiry = ALE::CHECKVAL<double>(L, 6);
    auto trigger = ALE::CHECKVAL<uint32>(L, 7);
    auto const* enabled = std::getenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED");
    auto now = AiMmoInstanceExit::Now();
    auto* ai = SoulRecoveryBody(p) ? GET_PLAYERBOT_AI(p) : nullptr;
    if (!enabled || std::string(enabled) != "1" || !ai || !AiMmoSoulAuthority::ValidId(id) ||
        !std::isfinite(expiry) || expiry <= now || expiry - now > 300000 ||
        p->GetMapId() != map || p->GetInstanceId() != instance || p->soulChatAuthority.Generation() != generation ||
        !trigger || AiMmoInstanceExit::FindExit(ai) != trigger)
    { ALE::Push(L, false); return 1; }
    if (mkdir(("/azerothcore/env/dist/logs/ai-mmo-recovery-" + id + ".once").c_str(), 0700) != 0)
    { ALE::Push(L, false); return 1; }
    auto const* portal = sObjectMgr->GetAreaTriggerTeleport(trigger);
    ai->instanceExit = {id, "walking", map, instance, trigger, portal->target_mapId, generation,
        static_cast<uint64_t>(expiry), now, 0, p->GetPositionX(), p->GetPositionY(), p->GetPositionZ(), 0};
    p->StopMoving(); p->GetMotionMaster()->Clear(); ai->rpgInfo.ChangeToIdle();
    if (ai->HasStrategy("new rpg", BOT_STATE_NON_COMBAT)) ai->ChangeStrategy("-new rpg", BOT_STATE_NON_COMBAT);
    ALE::Push(L, true); return 1; // UpdateAI owns traversal; this only admits it.
}
inline int ExecuteSoulRecovery(lua_State* L, Player* p)
{
    auto id = ALE::CHECKVAL<std::string>(L, 2);
    auto map = ALE::CHECKVAL<uint32>(L, 3), instance = ALE::CHECKVAL<uint32>(L, 4);
    auto generation = ALE::CHECKVAL<uint64>(L, 5);
    auto expiry = ALE::CHECKVAL<double>(L, 6);
    auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    auto const* enabled = std::getenv("AI_MMO_CONTINUOUS_SOUL_EXECUTION_ENABLED");
    if (!enabled || std::string(enabled) != "1" || !AiMmoSoulAuthority::ValidId(id) ||
        !std::isfinite(expiry) || expiry <= now || expiry - now > 60000 || !SoulRecoveryReady(p) ||
        p->GetMapId() != map || p->GetInstanceId() != instance || p->soulChatAuthority.Generation() != generation)
    { ALE::Push(L, false); return 1; }
    // The authenticated Lua adapter presents one durable, claimed soul plan.
    // Persist consumption before dispatch; uncertain attempts are never replayed.
    if (mkdir(("/azerothcore/env/dist/logs/ai-mmo-recovery-" + id + ".once").c_str(), 0700) != 0)
    { ALE::Push(L, false); return 1; }
    auto* ai = GET_PLAYERBOT_AI(p);
    p->StopMoving(); p->GetMotionMaster()->Clear();
    ai->rpgInfo.ChangeToIdle();
    if (ai->HasStrategy("new rpg", BOT_STATE_NON_COMBAT)) ai->ChangeStrategy("-new rpg", BOT_STATE_NON_COMBAT);
    // Use the real inventory item and normal use-item opcode. No CastSpell,
    // cooldown reset, LFG teleport, item creation or administrator relocation.
    bool issued = SoulRecoveryItem(ai).Use(p->GetItemByEntry(6948)) && p->FindCurrentSpellBySpellId(8690);
    if (issued) ai->SetNextCheckDelay(10 * IN_MILLISECONDS);
    ALE::Push(L, issued); return 1; // Dispatch is not arrival evidence.
}
}
