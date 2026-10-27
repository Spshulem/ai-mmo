#pragma once
#include "AiMmoCoordinationBinding.h"
#include "AiMmoContinuousDuel.h"
#include "Playerbots.h"
#include "Group.h"
#include "ObjectAccessor.h"
#include <optional>
#include <sstream>

namespace AiMmoCoordinationNative
{
inline std::optional<AiMmoCoordinationBinding::Request> Capture(Player* bot,Player* peer,std::string const& command)
{
    auto* ai=bot?GET_PLAYERBOT_AI(bot):nullptr;
    if(!bot || !peer || bot==peer || !ai || ai->IsRealPlayer() ||
        !AiMmoContinuousDuel::Selected(bot->GetGUID().GetCounter()) ||
        !AiMmoCoordinationBinding::Supported(command) || !bot->IsInWorld() || !peer->IsInWorld() ||
        !bot->IsAlive() || !peer->IsAlive() || !bot->GetSession() || !bot->GetSession()->IsBot() ||
        !peer->GetSession() || bot->IsBeingTeleported() || peer->IsBeingTeleported() ||
        bot->IsInFlight() || peer->IsInFlight() || bot->GetTransport() || peer->GetTransport() ||
        bot->GetTradeData() || peer->GetTradeData() || !bot->GetGroup() || bot->GetGroup()!=peer->GetGroup() ||
        bot->GetGroup()->GetLeaderGUID()!=peer->GetGUID() || bot->GetTeamId()!=peer->GetTeamId() ||
        bot->GetMapId()!=peer->GetMapId() || bot->GetInstanceId()!=peer->GetInstanceId() ||
        !(bot->GetPhaseMask()&peer->GetPhaseMask()))return std::nullopt;
    AiMmoCoordinationBinding::Request r;
    {std::lock_guard<std::mutex> lock(AiMmoContinuousDuel::bootMutex);r.boot=AiMmoContinuousDuel::currentBoot;}
    if(!AiMmoSoulAuthority::ValidId(r.boot))return std::nullopt;
    r.body=bot->GetGUID().GetCounter();r.peer=peer->GetGUID().GetCounter();
    r.generation=bot->soulChatAuthority.Generation();r.peerGeneration=peer->soulChatAuthority.Generation();
    r.command=command;r.observed=AiMmoContinuousDuel::Now();
    r.target=command=="do follow"?peer->GetGUID().GetRawValue():peer->GetTarget().GetRawValue();
    if(!r.target)return std::nullopt;
    if(command=="do attack my target"){
        auto* target=ai->GetUnit(peer->GetTarget());
        if(!target || !target->IsInWorld() || !target->IsAlive() || !bot->IsValidAttackTarget(target) ||
            target->GetMapId()!=bot->GetMapId() || target->GetInstanceId()!=bot->GetInstanceId() ||
            !(target->GetPhaseMask()&bot->GetPhaseMask()))return std::nullopt;
    }
    std::ostringstream s;
    s<<r.boot<<':'<<r.body<<':'<<r.generation<<':'<<r.peer<<':'<<r.peerGeneration<<':'
        <<bot->GetMapId()<<':'<<bot->GetInstanceId()<<':'<<bot->GetPhaseMask()<<':'<<peer->GetPhaseMask()<<':'
        <<bot->GetGroup()->GetGUID().GetRawValue()<<':'<<r.target<<':'<<command;
    r.snapshot=s.str();return r;
}
inline Player* PeekLeader(Player* bot,AiMmoCoordinationBinding::Binding const& binding)
{
    if(!bot || !bot->GetGroup())return nullptr;
    auto* peer=ObjectAccessor::FindConnectedPlayer(bot->GetGroup()->GetLeaderGUID());
    auto current=Capture(bot,peer,binding.request.command);
    if(!current || current->snapshot!=binding.request.snapshot ||
        !AiMmoCoordinationBinding::Valid(binding.request,AiMmoContinuousDuel::Now()))return nullptr;
    return peer;
}
inline Player* TakeLeader(Player* bot,AiMmoCoordinationBinding::Binding& binding)
{
    auto* peer=PeekLeader(bot,binding);
    return AiMmoCoordinationBinding::Attempt(binding,AiMmoContinuousDuel::Now(),peer!=nullptr)?peer:nullptr;
}
}
