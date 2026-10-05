#pragma once
#include "AiMmoDungeonEncounterAuthority.h"
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace AiMmoDungeonEncounterAuthority
{
class ReplayDirectory
{
    int fd=-1;
    static bool PrivateOwned(int directory)
    {
        struct stat info{};
        return directory>=0 && fstat(directory,&info)==0 && S_ISDIR(info.st_mode) &&
            info.st_uid==geteuid() && !(info.st_mode&(S_IWGRP|S_IWOTH));
    }
public:
    // Parent is opened by trusted native code, never from a request/model.
    explicit ReplayDirectory(int parent)
    {
        if(!PrivateOwned(parent))return;
        if(mkdirat(parent,"ai-mmo-encounter-once",0700)!=0 && errno!=EEXIST)return;
        int child=openat(parent,"ai-mmo-encounter-once",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        if(!PrivateOwned(child)||fsync(parent)!=0){if(child>=0)close(child);return;}fd=child;
    }
    ~ReplayDirectory(){if(fd>=0)close(fd);}
    ReplayDirectory(ReplayDirectory const&)=delete;
    ReplayDirectory& operator=(ReplayDirectory const&)=delete;
    bool Ready()const{return fd>=0;}
    template<class Selected,class Sync>
    bool Reserve(Request const& r,Member const& owner,uint64_t now,Selected selected,Sync sync)
    {
        if(!Ready()||!Valid(r,now,selected)||owner.body!=r.body)return false;
        bool matched=false;for(auto const& member:r.roster)if(member==owner)matched=true;
        if(!matched)return false;
        std::string suffix="-"+std::to_string(owner.body);
        // Run and dispatch are per independently approving owner; the lease
        // itself is globally one-shot. No changed boot/scope can reuse it.
        std::array<std::string,3> names{{"run-"+r.run+suffix,"dispatch-"+r.dispatch+suffix,"lease-"+owner.lease}};
        for(auto const& name:names)
        {
            int marker=openat(fd,name.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
            if(marker<0)return false;
            bool durable=sync(marker)==0;if(close(marker)!=0)durable=false;
            if(!durable||sync(fd)!=0)return false;
        }
        // Partial/uncertain writes intentionally remain burned. Failure may
        // lose an encounter, never replay its native execution after restart.
        return true;
    }
    template<class Selected>
    bool Reserve(Request const& r,Member const& owner,uint64_t now,Selected selected)
    {return Reserve(r,owner,now,selected,[](int descriptor){return fsync(descriptor);});}
};
template<class Selected>
bool ReserveEncounterOnce(Request const& r,Member const& owner,uint64_t now,Selected selected)
{
    int parent=open("/azerothcore/env/dist/logs",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(parent<0)return false;
    ReplayDirectory replay(parent);bool result=replay.Reserve(r,owner,now,selected);
    if(close(parent)!=0)result=false;
    return result;
}
}
