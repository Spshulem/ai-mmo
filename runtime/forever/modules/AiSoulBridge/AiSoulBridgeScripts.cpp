// SPDX-License-Identifier: GPL-2.0-or-later
// ScriptMgr registration for AiSoulBridge (worldserver module entry point).

#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "Chat.h"
#include "ChatCommand.h"
#include "Player.h"
#include "RBAC.h"
#include "ScriptMgr.h"
#include "SharedDefines.h"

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
        AiSoul::Bridge::Instance().OnPlayerLogin(player);
        AiSoul::Adapter::Instance().OnLogin(player, firstLogin);
    }

    void OnLogout(Player* player) override
    {
        AiSoul::Bridge::Instance().OnPlayerLogout(player);
        AiSoul::Adapter::Instance().OnLogout(player);
    }

    void OnChatSent(Player* player, uint32 type, uint32 /*lang*/, std::string const& msg) override
    {
        if (type == CHAT_MSG_SAY)
        {
            AiSoul::Bridge::Instance().OnSaySent(player, msg);
            AiSoul::Adapter::Instance().OnChat(player, "say", msg, nullptr);
        }
    }

    void OnChatSent(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string const& msg, Player* receiver) override
    {
        AiSoul::Bridge::Instance().OnWhisperSent(player, receiver, msg);
        AiSoul::Adapter::Instance().OnChat(player, "whisper", msg, receiver);
    }

    void OnChatSent(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string const& msg, Group* group) override
    {
        AiSoul::Adapter::Instance().OnPartyChat(player, msg, group);
    }

    void OnCreatureKill(Player* killer, Creature* killed) override
    {
        AiSoul::Bridge::Instance().OnCreatureKill(killer, killed);
        AiSoul::Adapter::Instance().OnCreatureKill(killer, killed);
    }

    void OnPlayerKilledByCreature(Creature* killer, Player* killed) override
    {
        AiSoul::Bridge::Instance().OnPlayerKilledByCreature(killer, killed);
        AiSoul::Adapter::Instance().OnPlayerKilledByCreature(killer, killed);
    }

    void OnPVPKill(Player* killer, Player* killed) override
    {
        AiSoul::Adapter::Instance().OnPvpKill(killer, killed);
    }

    void OnLevelChanged(Player* player, uint8 oldLevel) override
    {
        AiSoul::Bridge::Instance().OnLevelChanged(player, oldLevel);
        AiSoul::Adapter::Instance().OnLevelChanged(player, oldLevel);
    }

    void OnQuestStatusChange(Player* player, uint32 questId) override
    {
        AiSoul::Adapter::Instance().OnQuestStatusChange(player, questId);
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
        if (!player || !AiSoul::Adapter::Instance().Owns("economy"))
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
}
