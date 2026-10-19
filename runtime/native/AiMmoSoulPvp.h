#pragma once
#include <array>
#include <charconv>
#include <cstdint>
#include <string_view>

namespace AiMmoSoulPvp
{
template<class Player> bool NativeIdle(Player* p)
{
    // QueueOne reports packet dispatch, not admission. A packet awaiting core
    // processing makes a no-queue observation insufficient for reconciliation.
    return p && p->GetSession() && p->GetSession()->IsBot() && p->IsInWorld() &&
        !p->InBattleground() && !p->InBattlegroundQueue() &&
        p->GetSession()->GetPacketQueue().empty();
}
struct Cohort { std::array<std::uint32_t,10> ids{}; unsigned size=0; bool valid=true; };
inline Cohort Parse(char const* config)
{
    Cohort result;
    std::string_view text(config ? config : "");
    if (text.empty()) return result;
    while (!text.empty())
    {
        auto split=text.find(',');
        auto term=text.substr(0,split);
        std::uint32_t id=0;
        auto parsed=std::from_chars(term.data(),term.data()+term.size(),id);
        if (!id || parsed.ec!=std::errc{} || parsed.ptr!=term.data()+term.size() || result.size==10)
        { result.valid=false; return result; }
        for(unsigned i=0;i<result.size;++i) if(result.ids[i]==id) { result.valid=false; return result; }
        result.ids[result.size++]=id;
        if(split==std::string_view::npos) break;
        text.remove_prefix(split+1);
        if(text.empty()) { result.valid=false; return result; }
    }
    return result;
}
inline bool Selected(char const* alliance, char const* horde, std::uint32_t guid, unsigned team)
{
    auto a=Parse(alliance),h=Parse(horde);
    if(!a.valid || !h.valid || team>1) return false;
    for(unsigned i=0;i<a.size;++i) for(unsigned j=0;j<h.size;++j)
        if(a.ids[i]==h.ids[j]) return false;
    auto const& own=team==0 ? a : h;
    for(unsigned i=0;i<own.size;++i) if(own.ids[i]==guid) return true;
    return false;
}
inline bool PilotEligible(char const* alliance, char const* horde, bool fixedCohort,
    std::uint32_t guid, unsigned team, unsigned level)
{
    // The approved pilot is one bounded bracket inside the existing fixed100.
    // A roster entry never substitutes for cohort membership or native readiness.
    return fixedCohort && level>=10 && level<=19 && Selected(alliance,horde,guid,team);
}
}
