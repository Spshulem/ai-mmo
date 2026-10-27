#include "../runtime/native/AiMmoDungeonEncounterReplay.h"
#include <cassert>
#include <dirent.h>
#include <sys/wait.h>
#include <iostream>
using namespace AiMmoDungeonEncounterAuthority;
static std::string Id(unsigned n){auto s=std::to_string(n);return "11111111-1111-4111-8111-"+std::string(12-s.size(),'0')+s;}
static bool Selected(uint32_t body){return body>=101&&body<=200;}
static Request Fixture(unsigned n=0)
{
    Request r;r.run=Id(100+n);r.dispatch=Id(200+n);r.boot=Id(3);r.body=101;
    r.dungeon=6;r.map=36;r.instance=44;r.group=55;r.phase=1;r.targetPhase=3;r.targetEntry=644;
    r.targetGuid=0xf130000284000064ULL;r.expires=110000;
    for(unsigned i=0;i<5;++i)r.roster[i]={101+i,i==0?2u:i==1?4u:8u,22+i,i==0?0:7+i,Id(1000+n*5+i)};
    return r;
}
struct TemporaryDirectory
{
    char path[64]="/tmp/aimmo-encounter-replay-XXXXXX";int fd;
    TemporaryDirectory(){assert(mkdtemp(path));fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);}
    ~TemporaryDirectory()
    {
        int child=openat(fd,"ai-mmo-encounter-once",O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
        if(child>=0){DIR* contents=fdopendir(child);assert(contents);
            while(auto* entry=readdir(contents)){std::string name(entry->d_name);if(name=="."||name=="..")continue;
                assert(unlinkat(child,name.c_str(),0)==0);}
            closedir(contents);assert(unlinkat(fd,"ai-mmo-encounter-once",AT_REMOVEDIR)==0);
        }else unlinkat(fd,"ai-mmo-encounter-once",0);
        close(fd);assert(rmdir(path)==0);
    }
};
int main()
{
    TemporaryDirectory temp;auto r=Fixture();
    {ReplayDirectory store(temp.fd);assert(store.Ready());
        auto wrong=r;wrong.body=102;assert(!store.Reserve(wrong,r.roster[0],10000,Selected));
        wrong=r;wrong.targetPhase=2;assert(!store.Reserve(wrong,wrong.roster[0],10000,Selected));
        auto owner=r.roster[0];owner.nativeGeneration++;assert(!store.Reserve(r,owner,10000,Selected));
        wrong=r;wrong.run="../../escape";assert(!store.Reserve(wrong,wrong.roster[0],10000,Selected));
        assert(store.Reserve(r,r.roster[0],10000,Selected));assert(!store.Reserve(r,r.roster[0],10000,Selected));
        for(unsigned i=1;i<5;++i){auto peer=r;peer.body=r.roster[i].body;assert(store.Reserve(peer,peer.roster[i],10000,Selected));}
        auto reused=Fixture(1);reused.roster[0].lease=r.roster[0].lease;assert(!store.Reserve(reused,reused.roster[0],10000,Selected));
    }
    pid_t restart=fork();assert(restart>=0);
    if(restart==0){ReplayDirectory reopened(temp.fd);_exit(reopened.Ready()&&!reopened.Reserve(r,r.roster[0],10000,Selected)?0:1);}
    int status;assert(waitpid(restart,&status,0)==restart&&WIFEXITED(status)&&WEXITSTATUS(status)==0);
    auto concurrent=Fixture(3);std::array<pid_t,2> children{};
    for(auto& child:children){child=fork();assert(child>=0);if(child==0){ReplayDirectory store(temp.fd);
        _exit(store.Reserve(concurrent,concurrent.roster[0],10000,Selected)?0:1);}}
    unsigned winners=0;for(auto child:children){assert(waitpid(child,&status,0)==child&&WIFEXITED(status));winners+=WEXITSTATUS(status)==0;}assert(winners==1);
    for(unsigned failure=1;failure<=6;++failure){auto uncertain=Fixture(10+failure);unsigned calls=0;
        {ReplayDirectory store(temp.fd);assert(!store.Reserve(uncertain,uncertain.roster[0],10000,Selected,[&](int descriptor){
            if(++calls==failure){errno=EIO;return -1;}return fsync(descriptor);}));assert(calls==failure);}
        ReplayDirectory reopened(temp.fd);assert(!reopened.Reserve(uncertain,uncertain.roster[0],10000,Selected));}
    {ReplayDirectory invalid(-1);assert(!invalid.Ready());assert(!invalid.Reserve(r,r.roster[0],10000,Selected));}
    {TemporaryDirectory link;assert(symlinkat(temp.path,link.fd,"ai-mmo-encounter-once")==0);ReplayDirectory denied(link.fd);assert(!denied.Ready());}
    {TemporaryDirectory shared;assert(fchmod(shared.fd,0777)==0);ReplayDirectory denied(shared.fd);assert(!denied.Ready());assert(fchmod(shared.fd,0700)==0);}
    std::cout<<"Encounter durable owner replay, process restart/race, fsync uncertainty and path safety PASS; not execution\n";
}
