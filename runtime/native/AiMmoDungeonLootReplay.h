#pragma once
#include "AiMmoDungeonLoot.h"
#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace AiMmoDungeonLoot
{
class ReplayDirectory
{
    int fd=-1;
    static bool Owned(int d){struct stat s{};return d>=0&&fstat(d,&s)==0&&S_ISDIR(s.st_mode)&&
        s.st_uid==geteuid()&&!(s.st_mode&(S_IWGRP|S_IWOTH));}
public:
    explicit ReplayDirectory(int parent){
        if(!Owned(parent)||(mkdirat(parent,"ai-mmo-loot-once",0700)!=0&&errno!=EEXIST))return;
        int child=openat(parent,"ai-mmo-loot-once",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
        if(!Owned(child)||fsync(parent)!=0){if(child>=0)close(child);return;}fd=child;
    }
    ~ReplayDirectory(){if(fd>=0)close(fd);}
    ReplayDirectory(ReplayDirectory const&)=delete;ReplayDirectory& operator=(ReplayDirectory const&)=delete;
    bool Ready()const{return fd>=0;}
    template<class Selected,class Sync>bool Reserve(Request const& r,uint64_t now,Selected selected,Sync sync){
        if(!Ready()||!Valid(r,now,selected))return false;
        // Only this independent lease is consumed. Never consume/renew the
        // original combat run, dispatch or peer consent as loot permission.
        auto name="lease-"+r.lease;
        int marker=openat(fd,name.c_str(),O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
        if(marker<0)return false;
        bool durable=sync(marker)==0;if(close(marker)!=0)durable=false;
        return durable&&sync(fd)==0; // uncertain markers stay burned
    }
    template<class Selected>bool Reserve(Request const& r,uint64_t now,Selected selected)
    {return Reserve(r,now,selected,[](int d){return fsync(d);});}
};
template<class Selected>bool ReserveOnce(Request const& r,uint64_t now,Selected selected){
    int parent=open("/azerothcore/env/dist/logs",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(parent<0)return false;
    ReplayDirectory store(parent);bool okay=store.Reserve(r,now,selected);
    if(close(parent)!=0)okay=false;
    return okay;
}
}
