#pragma once
#include "AiMmoSoulAuthority.h"
#include "Playerbots.h"
#include "UseItemAction.h"
#include "UpdateTime.h"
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
    return !ai->HasRealPlayerMaster() && !ai->rendezvousTarget && !ai->reagentTravel.valid && !leased &&
        p->IsAlive() && !p->IsInCombat() && !p->IsNonMeleeSpellCast(false) && !p->GetGroup() &&
        !p->GetTradeData() && !p->IsInFlight() && !p->IsBeingTeleported() && !p->InBattleground() &&
        !p->InBattlegroundQueue() && p->GetMap() && p->GetMap()->IsDungeon() && p->GetInstanceId() &&
        item && p->CanUseItem(item) == EQUIP_ERR_OK && !p->HasSpellCooldown(8690) &&
        sWorldUpdateTime.GetLastUpdateTime() > 0 && sWorldUpdateTime.GetLastUpdateTime() <= 500 &&
        sWorldUpdateTime.GetPercentile(95) > 0 && sWorldUpdateTime.GetPercentile(95) <= 500;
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
    return 1;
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
