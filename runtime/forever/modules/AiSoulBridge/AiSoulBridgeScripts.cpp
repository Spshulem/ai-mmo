// SPDX-License-Identifier: GPL-2.0-or-later
// ScriptMgr registration for AiSoulBridge (worldserver module entry point).

#include "AiSoulAdapter.h"
#include "AiSoulBridge.h"
#include "Player.h"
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

    void OnChatSent(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string const& msg, Group* /*group*/) override
    {
        AiSoul::Adapter::Instance().OnChat(player, "party", msg, nullptr);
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

} // namespace

void AddSC_ai_soul_bridge()
{
    new ai_soul_bridge_world();
    new ai_soul_bridge_player();
}
