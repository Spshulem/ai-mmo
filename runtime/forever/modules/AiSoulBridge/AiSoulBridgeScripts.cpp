// SPDX-License-Identifier: GPL-2.0-or-later
// ScriptMgr registration for AiSoulBridge (worldserver module entry point).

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

    void OnLogin(Player* player, bool /*firstLogin*/) override
    {
        AiSoul::Bridge::Instance().OnPlayerLogin(player);
    }

    void OnLogout(Player* player) override
    {
        AiSoul::Bridge::Instance().OnPlayerLogout(player);
    }

    void OnChatSent(Player* player, uint32 type, uint32 /*lang*/, std::string const& msg) override
    {
        if (type == CHAT_MSG_SAY)
            AiSoul::Bridge::Instance().OnSaySent(player, msg);
    }

    void OnChatSent(Player* player, uint32 /*type*/, uint32 /*lang*/, std::string const& msg, Player* receiver) override
    {
        AiSoul::Bridge::Instance().OnWhisperSent(player, receiver, msg);
    }

    void OnCreatureKill(Player* killer, Creature* killed) override
    {
        AiSoul::Bridge::Instance().OnCreatureKill(killer, killed);
    }

    void OnPlayerKilledByCreature(Creature* killer, Player* killed) override
    {
        AiSoul::Bridge::Instance().OnPlayerKilledByCreature(killer, killed);
    }

    void OnLevelChanged(Player* player, uint8 oldLevel) override
    {
        AiSoul::Bridge::Instance().OnLevelChanged(player, oldLevel);
    }
};

} // namespace

void AddSC_ai_soul_bridge()
{
    new ai_soul_bridge_world();
    new ai_soul_bridge_player();
}
