#pragma once
#include "AiMmoContinuousDuel.h"
#include "Playerbots.h"
#include "Chat.h"
#include "SocialMgr.h"
#include <cmath>
#include <sstream>

// Observation of the existing directed conversation, not action authority.
// Receipts contain no message, name or generated text. Client reading is unknown.
namespace AiMmoChatDelivery
{
inline std::string Boot()
{
    std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);
    return AiMmoContinuousDuel::currentBoot;
}
inline bool Ready(Player* sender, Player* recipient, std::string const& channel)
{
    auto* ai=sender ? GET_PLAYERBOT_AI(sender) : nullptr;
    if (!sender || !recipient || sender==recipient || !ai || ai->IsRealPlayer() ||
        !AiMmoContinuousDuel::Selected(sender->GetGUID().GetCounter()) ||
        !sender->IsInWorld() || !recipient->IsInWorld() || !sender->GetSession() ||
        !sender->GetSession()->IsBot() || !recipient->GetSession() || !sender->CanSpeak() || Boot().empty()) return false;
    if (channel=="whisper")
        return recipient->isAcceptWhispers() && !recipient->GetSocial()->HasIgnore(sender->GetGUID());
    return channel=="say" && sender->GetTeamId()==recipient->GetTeamId() &&
        sender->GetMapId()==recipient->GetMapId() && sender->GetInstanceId()==recipient->GetInstanceId() &&
        (sender->GetPhaseMask() & recipient->GetPhaseMask()) &&
        sender->IsWithinDistInMap(recipient,25.0f) && recipient->CanSeeOrDetect(sender);
}
inline std::string Snapshot(Player* sender, Player* recipient, std::string const& channel)
{
    std::ostringstream out;
    out << Boot() << ':' << channel << ':' << sender->GetGUID().GetCounter() << ':'
        << sender->soulChatAuthority.Generation() << ':' << recipient->GetGUID().GetCounter() << ':'
        << recipient->soulChatAuthority.Generation() << ':' << sender->GetMapId() << ':'
        << sender->GetInstanceId() << ':' << sender->GetPhaseMask() << ':' << recipient->GetMapId() << ':'
        << recipient->GetInstanceId() << ':' << recipient->GetPhaseMask();
    return out.str();
}
inline void Push(lua_State* L, Player* sender, Player* recipient, std::string const& channel,
    uint64_t observed, std::string const& decision={})
{
    lua_newtable(L);
    auto text=[L](char const* key,std::string const& value){lua_pushstring(L,value.c_str());lua_setfield(L,-2,key);};
    auto number=[L](char const* key,uint64_t value){lua_pushnumber(L,value);lua_setfield(L,-2,key);};
    text("format",decision.empty()?"native-directed-chat-context-v1":"native-directed-chat-delivery-v1");
    text("boot_id",Boot()); text("channel",channel); text("snapshot",Snapshot(sender,recipient,channel));
    number("character_guid",sender->GetGUID().GetCounter());
    number("native_generation",sender->soulChatAuthority.Generation());
    number("recipient_guid",recipient->GetGUID().GetCounter());
    number("recipient_native_generation",recipient->soulChatAuthority.Generation());
    number("map_id",sender->GetMapId()); number("instance_id",sender->GetInstanceId());
    number("phase_mask",sender->GetPhaseMask()); number("recipient_map_id",recipient->GetMapId());
    number("recipient_instance_id",recipient->GetInstanceId()); number("recipient_phase_mask",recipient->GetPhaseMask());
    number("observed_at_ms",observed);
    if (!decision.empty())
    {
        text("decision_id",decision);text("evidence_source",channel=="whisper"?"native_target_whisper_packet":"native_public_say_dispatch");
        lua_pushboolean(L,false);lua_setfield(L,-2,"client_read_verified");
    }
}
}
namespace LuaUnit
{
inline int ReadSoulDirectedChatContext(lua_State* L, Unit* unit)
{
    auto* sender=unit?unit->ToPlayer():nullptr;
    auto* recipient=ALE::CHECKOBJ<Player>(L,2);
    auto channel=ALE::CHECKVAL<std::string>(L,3);
    if (!AiMmoChatDelivery::Ready(sender,recipient,channel)) {lua_pushnil(L);return 1;}
    AiMmoChatDelivery::Push(L,sender,recipient,channel,AiMmoContinuousDuel::Now());return 1;
}
inline int SendSoulDirectedChat(lua_State* L, Unit* unit)
{
    auto* sender=unit?unit->ToPlayer():nullptr;
    auto* recipient=ALE::CHECKOBJ<Player>(L,2);
    auto channel=ALE::CHECKVAL<std::string>(L,3),message=ALE::CHECKVAL<std::string>(L,4);
    auto decision=ALE::CHECKVAL<std::string>(L,5),snapshot=ALE::CHECKVAL<std::string>(L,6);
    auto observedRaw=ALE::CHECKVAL<double>(L,7);
    auto now=AiMmoContinuousDuel::Now();
    bool validObserved=std::isfinite(observedRaw) && observedRaw>0 &&
        observedRaw<=9007199254740991.0 && std::floor(observedRaw)==observedRaw;
    auto observed=validObserved?static_cast<uint64_t>(observedRaw):uint64_t{0};
    if (!AiMmoSoulAuthority::ValidId(decision) || message.empty() || message.size()>1600 ||
        !observed || now<observed || now-observed>=60000 ||
        !AiMmoChatDelivery::Ready(sender,recipient,channel) || snapshot!=AiMmoChatDelivery::Snapshot(sender,recipient,channel))
    {ALE::Push(L,false);lua_pushnil(L);return 2;}
    if (channel=="whisper")
    {
        WorldPacket packet;
        ChatHandler::BuildChatPacket(packet,CHAT_MSG_WHISPER,LANG_UNIVERSAL,sender,recipient,message);
        recipient->SendDirectMessage(&packet);
    }
    else sender->Say(message,LANG_UNIVERSAL); // Public broadcast, never a disguised private SAY packet.
    ALE::Push(L,true);
    AiMmoChatDelivery::Push(L,sender,recipient,channel,now,decision);
    return 2;
}
}
