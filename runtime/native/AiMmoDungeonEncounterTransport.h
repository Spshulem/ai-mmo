#pragma once
#include "AiMmoDungeonEncounterAuthority.h"
#include <string_view>
#include <vector>

// Value decoding only. Never performs native admission, consent lookup, peer
// Player access, durable consume, movement, attacks or completion reporting.
namespace AiMmoDungeonEncounterTransport
{
inline bool Split(std::string_view text, char separator, std::size_t count, std::vector<std::string_view>& out)
{
    out.clear(); std::size_t start=0;
    for (std::size_t i=0;i<=text.size();++i) if (i==text.size() || text[i]==separator)
    {
        if (i==start || out.size()>=count) return false;
        out.push_back(text.substr(start,i-start)); start=i+1;
    }
    return out.size()==count;
}
inline bool Decimal(std::string_view text, uint64_t maximum, uint64_t& result, bool allowZero=false)
{
    if (text.empty() || text.size()>16) return false;
    if(text[0]=='0') { if(allowZero && text.size()==1) { result=0; return true; } return false; }
    uint64_t value=0;
    for(char c:text)
    {
        if(c<'0'||c>'9') return false;
        auto digit=unsigned(c-'0');
        if(value>maximum/10 || (value==maximum/10 && digit>maximum%10)) return false;
        value=value*10+digit;
    }
    result=value; return true;
}
inline bool HexGuid(std::string_view text, uint64_t& result)
{
    if(text.size()!=16) return false;
    uint64_t value=0;
    for(char c:text)
    {
        unsigned digit;
        if(c>='0'&&c<='9') digit=unsigned(c-'0');
        else if(c>='a'&&c<='f') digit=unsigned(c-'a'+10);
        else return false;
        value=(value<<4)|digit;
    }
    if(!value) return false;
    result=value; return true;
}
template<class Selected>
bool Decode(std::string const& text, uint32_t ownerBody, uint64_t now, Selected selected,
    AiMmoDungeonEncounterAuthority::Request& output)
{
    using namespace AiMmoDungeonEncounterAuthority;
    if(text.empty()||text.size()>2048) return false;
    std::vector<std::string_view> fields;
    if(!Split(text,'|',15,fields)||fields[0]!="enc1") return false;
    Request r; r.boot=fields[1]; r.run=fields[2]; r.dispatch=fields[3];
    uint32_t* values[]={&r.body,&r.dungeon,&r.map,&r.instance,&r.group,&r.phase,&r.targetPhase,&r.targetEntry};
    for(unsigned i=0;i<8;++i)
    {
        uint64_t value;
        if(!Decimal(fields[4+i],0xffffffffULL,value)) return false;
        *values[i]=uint32_t(value);
    }
    if(r.body!=ownerBody || !HexGuid(fields[12],r.targetGuid) ||
        !Decimal(fields[13],9007199254740991ULL,r.expires) || fields[14].size()>1024) return false;
    std::vector<std::string_view> members,parts;
    if(!Split(fields[14],';',5,members)) return false;
    for(unsigned i=0;i<5;++i)
    {
        if(!Split(members[i],':',5,parts)) return false;
        uint64_t body,native,actor,role;
        if(!Decimal(parts[0],0xffffffffULL,body)||!Decimal(parts[1],9007199254740991ULL,native)||
            !Decimal(parts[2],9007199254740991ULL,actor,true)||!Decimal(parts[3],8,role)) return false;
        r.roster[i]=Member{uint32_t(body),uint32_t(role),native,actor,std::string(parts[4])};
    }
    if(!Valid(r,now,selected)) return false;
    output=std::move(r); return true; // failed decoding never partially overwrites caller scope
}
}
