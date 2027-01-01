// SPDX-License-Identifier: GPL-2.0-or-later
// ScriptMgr registration for AiSoulBridge (worldserver module entry point).

#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "AiSoulChat.h"
#include "Channel.h"
#include "AiSoulCoordination.h"
#include "AiSoulDuel.h"
#include "AiSoulDungeon.h"
#include "AiSoulDungeonEncounter.h"
#include "AiSoulGathering.h"
#include "AiSoulInterrupts.h"
#include "AiSoulWorldTick.h"
#include "Chat.h"
#include "ChatCommand.h"
#include "Player.h"
#include "RBAC.h"
#include "ScriptMgr.h"
#include "SharedDefines.h"
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
#include "Bot/ChannelChat.h"
#endif

namespace
{

class ai_soul_bridge_world : public WorldScript
{
public:
    ai_soul_bridge_world() : WorldScript("ai_soul_bridge_world") { }

    void OnWorldInitialized() override
    {
        AiSoul::Bridge::Instance().Init();
    }

    void OnBeforeMapsUpdate(uint32 diff) override
    {
        // TrinityCore keeps only the last world diff; 3.3.5 load gates read a table.
        AiSoul::WorldTicks().UpdateWithDiff(diff);
        AiSoul::Bridge::Instance().OnWorldUpdate(diff);
    }

    void OnShutdown() override
    {
        AiSoul::Bridge::Instance().Shutdown();
    }
};

class ai_soul_bridge_player : public PlayerScript
{
public:
    ai_soul_bridge_player() : PlayerScript("ai_soul_bridge_player") { }

    void OnLogin(Player* player, bool firstLogin) override
    {
        AiSoul::Chat::OnLogin(player);
        AiSoul::Dungeon::OnLogin(player);
        AiSoul::Bridge::Instance().OnPlayerLogin(player);
        AiSoul::Adapter::Instance().OnLogin(player, firstLogin);
    }

    void OnLogout(Player* player) override
    {
        AiSoul::DungeonEncounter::OnLogout(player);
        AiSoul::Dungeon::OnLogout(player);
        AiSoul::Adapter::Instance().OnLogout(player);
        AiSoul::Chat::OnLogout(player);
    }

    void OnChatSent(Player* player, uint32 type, uint32 /*lang*/, std::string const& msg) override
    {
        if (type == CHAT_MSG_SAY)
            AiSoul::Adapter::Instance().OnChat(player, "say", msg, nullptr);
    }

    void OnChatSent(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string const& msg, Player* receiver) override
    {
        AiSoul::Adapter::Instance().OnChat(player, "whisper", msg, receiver);
    }

    void OnChatSent(Player* player, uint32 type, uint32 /*lang*/, std::string const& msg, Group* group) override
    {
        AiSoul::Adapter::Instance().OnPartyChat(player, msg, group, type);
    }

    // Forward human lines in General (1), Trade (2), and LookingForGroup to the sidecar.
    void OnChat(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string& msg, Channel* channel) override
    {
        if (!channel)
            return;
        uint32 const chId = channel->GetChannelId();
        if (chId == 1)
            AiSoul::Adapter::Instance().OnGeneralChat(player, msg);
        else if (chId == 2)
            AiSoul::Adapter::Instance().OnPublicChannelChat(player, "trade", msg);
        else
        {
#ifdef AI_SOUL_BRIDGE_WITH_PLAYERBOT_V2
            uint32 const lfgId = Playerbot::V2::ChannelChat::LfgChannelId();
            if (lfgId != 0 && chId == lfgId)
                AiSoul::Adapter::Instance().OnPublicChannelChat(player, "lfg", msg);
#else
            if (chId == 26)
                AiSoul::Adapter::Instance().OnPublicChannelChat(player, "lfg", msg);
#endif
        }
    }

    void OnDuelRequest(Player* target, Player* challenger) override
    {
        AiSoul::Adapter::Instance().OnDuel("requested", challenger, target, nullptr);
    }

    void OnDuelStart(Player* player1, Player* player2) override
    {
        AiSoul::Adapter::Instance().OnDuel("started", player1, player2, nullptr);
    }

    void OnDuelEnd(Player* winner, Player* loser, DuelCompleteType type) override
    {
        char const* endType = type == DUEL_WON ? "won" : type == DUEL_FLED ? "fled" : "interrupted";
        AiSoul::Adapter::Instance().OnDuel("ended", winner, loser, endType);
    }

    void OnCreatureKill(Player* killer, Creature* killed) override
    {
        AiSoul::Adapter::Instance().OnCreatureKill(killer, killed);
    }

    void OnPlayerKilledByCreature(Creature* killer, Player* killed) override
    {
        AiSoul::Adapter::Instance().OnPlayerKilledByCreature(killer, killed);
    }

    void OnPVPKill(Player* killer, Player* killed) override
    {
        AiSoul::Adapter::Instance().OnPvpKill(killer, killed);
    }

    void OnLevelChanged(Player* player, uint8 oldLevel) override
    {
        AiSoul::Adapter::Instance().OnLevelChanged(player, oldLevel);
    }

    void OnQuestStatusChange(Player* player, uint32 questId) override
    {
        AiSoul::Adapter::Instance().OnQuestStatusChange(player, questId);
    }

    // After the normal native inventory insertion of a looted item (Player::StoreLootItem).
    void OnLootItem(Player* player, Item* item) override
    {
        AiSoul::Gathering::OnLootItem(player, item);
        AiSoul::DungeonEncounter::OnLootItem(player, item);
    }

    // soul_interrupts.lua PLAYER_EVENT_ON_GIVE_XP (12); emitted only while the sidecar asks for it.
    void OnGiveXP(Player* player, uint32& amount, Unit* victim) override
    {
        AiSoul::Interrupts::OnGiveXP(player, amount, victim);
    }
};

// ".shop ..." and ".econ ..." forward to the sidecar's economy controller.
class ai_soul_bridge_commands : public CommandScript
{
public:
    ai_soul_bridge_commands() : CommandScript("ai_soul_bridge_commands") { }

    std::span<Trinity::ChatCommands::ChatCommandBuilder const> GetCommands() const override
    {
        using namespace Trinity::ChatCommands;
        static ChatCommandTable commandTable =
        {
            { "shop", HandleShop, rbac::RBAC_PERM_COMMAND_HELP, Console::No },
            { "econ", HandleShop, rbac::RBAC_PERM_COMMAND_HELP, Console::No },
        };
        return commandTable;
    }

    static bool HandleShop(ChatHandler* handler, Trinity::ChatCommands::Tail args)
    {
        Player* player = handler->GetPlayer();
        if (!player || !AiSoul::Adapter::Instance().Enabled())
            return false;
        AiSoul::Adapter::Instance().OnShopCommand(player, ".shop " + std::string(args));
        return true;
    }
};

} // namespace

void AddSC_ai_soul_bridge()
{
    new ai_soul_bridge_world();
    new ai_soul_bridge_player();
    new ai_soul_bridge_commands();
    AiSoul::Duel::AddScripts();
}
