#include "../runtime/native/AiMmoDungeonEncounterTransport.h"
#include <cassert>
#include <iostream>
#include <memory>
using namespace AiMmoDungeonEncounterAuthority;
static bool Selected(uint32_t body) { return body>=101 && body<=200; }
static std::string Id(unsigned n) { auto t=std::to_string(n);return "11111111-1111-4111-8111-"+std::string(12-t.size(),'0')+t; }
static std::string Wire()
{
    std::string roster;
    for(unsigned i=0;i<5;++i) { if(i)roster+=';'; roster+=std::to_string(101+i)+":"+std::to_string(22+i)+":"+
        std::to_string(7+i)+":"+std::to_string(i==0?2:i==1?4:8)+":"+Id(10+i); }
    return "enc1|"+Id(100)+"|"+Id(101)+"|"+Id(102)+"|101|6|36|44|55|1|3|644|f130000284000064|1060000|"+roster;
}
static std::string Change(std::string text,std::string const& old,std::string const& value)
{ auto at=text.find(old);assert(at!=std::string::npos);text.replace(at,old.size(),value);return text; }
int main(int argc,char** argv)
{
    using AiMmoDungeonEncounterTransport::Decode;
    if(argc==2 && std::string(argv[1])=="--stdin")
    {
        Gate gate{Selected};assert(gate.BindBoot(Id(100)));
        std::array<Request,5> requests;std::array<Snapshot,5> snapshots;
        std::array<std::unique_ptr<Ledger>,5> owners;
        std::string line;unsigned count=0;
        while(std::getline(std::cin,line))
        {
            assert(count<5);auto& r=requests[count];assert(Decode(line,101+count,1000000,Selected,r));
            assert(r.targetGuid==0xf130000284000064ULL && r.targetPhase==3 && r.phase==1);
            assert(r.boot==Id(100)&&r.run==Id(101)&&r.dispatch==Id(102)&&r.expires==1060000);
            auto& s=snapshots[count];s.body=r.body;s.boot=r.boot;s.map=r.map;s.instance=r.instance;s.group=r.group;
            s.phase=r.phase;s.targetPhase=r.targetPhase;s.targetGuid=r.targetGuid;s.targetEntry=r.targetEntry;s.ready=true;
            for(unsigned i=0;i<5;++i){s.roster[i]=r.roster[i].body;if(r.roster[i].body==r.body){
                s.role=r.roster[i].role;s.nativeGeneration=r.roster[i].nativeGeneration;s.actorGeneration=r.roster[i].actorGeneration;}}
            owners[count]=std::make_unique<Ledger>(gate);assert(owners[count]->Admit(r,s,1000000,Selected));++count;
        }
        assert(count==5);std::set<std::string> durable;
        for(unsigned i=0;i<5;++i){assert(owners[i]->Consume(requests[i],snapshots[i],1000000,
            [&](Request const&,Member const& m){return durable.insert(m.lease).second;}));
            assert(gate.Allows(requests[0],1000000)==(i==4));}
        assert(durable.size()==5);std::cout<<"Cross-language exact five-owner wire and authority contract PASS; not live gameplay\n";return 0;
    }
    Request good;assert(Decode(Wire(),101,1000000,Selected,good));assert(good.targetGuid==0xf130000284000064ULL);
    std::vector<std::string> malformed={"",Wire()+"|extra",Wire()+";",std::string(2049,'x')};
    for(auto const& pair:std::vector<std::pair<std::string,std::string>>{
        {"enc1|","enc2|"},{"|101|6|","|102|6|"},{"|6|36|","|7|36|"},
        {"|1|3|644|","|1|2|644|"},{"|1|3|644|","|1|0|644|"},
        {"|1060000|","|1120001|"},{"|1060000|","|1000000|"},{"|1060000|","|9007199254740992|"},
        {"|101|","|0101|"},{"|101|","|+101|"},{"|101|","|4294967296|"},
        {"f130000284000064","F130000284000064"},{"f130000284000064","0xf130000284000064"},
        {"f130000284000064","0000000000000000"},{"f130000284000064","f1300002840000640"},
        {"101:22:7:2:","101:22:9007199254740992:2:"},{"101:22:7:2:","101:9007199254740992:7:2:"},
        {"102:23:8:4:","101:23:8:4:"},{"102:23:8:4:","102:23:8:2:"},{Id(11),Id(10)},
        {"105:26:11:8:","201:26:11:8:"},{Id(100),"invalid"}})malformed.push_back(Change(Wire(),pair.first,pair.second));
    for(auto const& wire:malformed){auto output=good;assert(!Decode(wire,101,1000000,Selected,output));assert(Exact(output,good));}
    auto output=good;assert(!Decode(Wire(),102,1000000,Selected,output));assert(Exact(output,good));
    assert(Decode(Change(Wire(),"101:22:7:2:","101:22:0:2:"),101,1000000,Selected,output));
    assert(output.roster[0].actorGeneration==0);
    std::cout<<"Bounded canonical encounter wire parsing, scope and overflow rejection PASS\n";
}
