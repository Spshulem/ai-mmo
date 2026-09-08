#pragma once

#include <cstdint>
#include <map>
#include <optional>
#include <sstream>
#include <string>

// Owning AI thread only. These records must never be read from a TCP worker.
// A bot lifetime bounds the ledger; destroying it also destroys queued work.
namespace AiMmoQuestControl
{
struct Intent
{
    std::string cancellation, commitment, boot;
    uint64_t version=0, soul=0, guid=0, generation=0, quest=0, group=0, issued=0, expires=0;
    std::string identity;
};
inline bool Uuid(std::string const& value)
{
    if (value.size()!=36 || value[14]<'1' || value[14]>'8' || std::string("89ab").find(value[19])==std::string::npos) return false;
    for (size_t i=0;i<value.size();++i)
    {
        bool dash=i==8||i==13||i==18||i==23;
        char c=value[i];
        if (dash ? c!='-' : !((c>='0'&&c<='9')||(c>='a'&&c<='f'))) return false;
    }
    return true;
}
inline bool Number(std::string const& value,uint64_t& out,uint64_t max)
{
    if (value.empty() || value.size()>16 || (value.size()>1 && value[0]=='0')) return false;
    out=0;
    for (char c:value)
    {
        if(c<'0'||c>'9'||out>(max-static_cast<unsigned>(c-'0'))/10) return false;
        out=out*10+static_cast<unsigned>(c-'0');
    }
    return out<=max;
}
inline std::optional<Intent> Parse(std::string const& text)
{
    if (text.size()>512) return {};
    std::istringstream in(text);
    std::string verb,extra,values[8]; Intent i;
    if (!(in>>verb>>i.cancellation>>i.commitment>>i.boot) || verb!="cancel" ||
        !Uuid(i.cancellation)||!Uuid(i.commitment)||!Uuid(i.boot)) return {};
    for(auto& value:values) if(!(in>>value)) return {};
    if(in>>extra) return {};
    constexpr uint64_t safe=9007199254740991ULL, u32=4294967295ULL;
    if(!Number(values[0],i.version,safe)||!Number(values[1],i.soul,u32)||!Number(values[2],i.guid,u32)||
       !Number(values[3],i.generation,safe)||!Number(values[4],i.quest,u32)||!Number(values[5],i.group,u32)||
       !Number(values[6],i.issued,safe)||!Number(values[7],i.expires,safe)||
       !i.soul||!i.guid||!i.quest||!i.group||!i.issued||i.expires<=i.issued||i.expires-i.issued>30000) return {};
    // Canonical identity makes an operation ID immutable even across retries.
    std::ostringstream identity;
    identity<<i.cancellation<<' '<<i.commitment<<' '<<i.boot;
    for(auto const& value:values) identity<<' '<<value;
    i.identity=identity.str(); return i;
}
struct Receipt { Intent intent; uint64_t observed=0; std::string result; bool revoked=false; };
class Ledger
{
    std::map<std::string,Receipt> operations;
    std::map<std::string,uint64_t> revoked;
public:
    std::optional<Receipt> latest;
    bool Revoked(std::string const& commitment) const { return revoked.count(commitment)!=0; }
    template<class Clear>
    bool Cancel(Intent const& i,uint64_t now,bool protectedActor,uint64_t guid,uint64_t group,
                uint64_t selectedQuest,std::string const& selectedCommitment,Clear clear)
    {
        auto prior=operations.find(i.cancellation);
        if(prior!=operations.end())
        {
            if(prior->second.intent.identity==i.identity) { latest=prior->second;return latest->revoked; }
            latest=Receipt{i,now,"identity_changed",false};return false;
        }
        std::string result;
        if(now<i.issued||now>i.expires) result="stale";
        else if(protectedActor||guid!=i.guid) result="protected";
        else if(group!=i.group) result="group_changed";
        else if(operations.size()>=128) result="capacity";
        else if(selectedQuest==i.quest && selectedCommitment==i.commitment) result="cancelled";
        else if(selectedQuest==0 && selectedCommitment.empty() && revoked.count(i.commitment) && revoked.at(i.commitment)==i.quest) result="already_clear";
        else result="different_objective";
        bool ok=result=="cancelled"||result=="already_clear";
        // Never evict tombstones: queued tagged commands must stay revoked.
        if(ok) { revoked[i.commitment]=i.quest; if(result=="cancelled") clear(); }
        latest=Receipt{i,now,result,ok};
        if(operations.size()<128) operations.emplace(i.cancellation,*latest);
        return ok;
    }
    std::string Snapshot(uint64_t selectedQuest) const
    {
        if(!latest) return "format=native-quest-cancellation-v1 unavailable=1";
        auto const& r=*latest;auto const& i=r.intent;std::ostringstream out;
        out<<"format=native-quest-cancellation-v1 cancellation_id="<<i.cancellation<<" commitment_id="<<i.commitment
           <<" boot_id="<<i.boot<<" expected_version="<<i.version<<" soul_id="<<i.soul<<" character_guid="<<i.guid
           <<" generation="<<i.generation<<" quest_id="<<i.quest<<" group_id="<<i.group<<" observed_ms="<<r.observed
           <<" result="<<r.result<<" tagged_focus_revoked="<<r.revoked<<" selected_quest_id="<<selectedQuest;
        return out.str();
    }
};
}
