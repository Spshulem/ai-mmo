#include "../runtime/native/AiMmoDungeonLootReplay.h"
#include <cassert>
#include <dirent.h>
#include <sys/wait.h>
#include <thread>
#include <atomic>
using namespace AiMmoDungeonLoot;
std::string Id(unsigned n){auto s=std::to_string(n);return "00000000-0000-4000-8000-"+std::string(12-s.size(),'0')+s;}
Request Fixture(unsigned n=0){Request r;r.lease=Id(100+n);r.boot=Id(1);r.encounter=Id(2);r.dispatch=Id(3);
 r.defeatLease=Id(4);r.action=Id(5);r.body=101;r.map=36;r.instance=44;r.group=55;r.phase=r.targetPhase=1;
 r.entry=644;r.item=118;r.count=2;r.slot=0;r.method=3;r.nativeGeneration=22;r.actorGeneration=0;
 r.target=0xf130000284000064ULL;r.defeatAt=1000;r.expires=31000;r.roster={{101,102,103,104,105}};return r;}
bool Selected(uint32_t n){return n>=101&&n<=200;}
std::string Wire(Request const& r){return "loot1|"+r.lease+"|"+r.boot+"|"+r.encounter+"|"+r.dispatch+"|"+r.defeatLease+
 "|"+r.action+"|101|36|44|55|1|1|644|118|2|0|3|22|0|f130000284000064|1000|31000|ordinary|own|101;102;103;104;105";}
struct TemporaryDirectory{
 char path[64]="/tmp/aimmo-loot-replay-XXXXXX";int fd;
 TemporaryDirectory(){assert(mkdtemp(path));fd=open(path,O_RDONLY|O_DIRECTORY|O_CLOEXEC);assert(fd>=0);}
 ~TemporaryDirectory(){int child=openat(fd,"ai-mmo-loot-once",O_RDONLY|O_DIRECTORY|O_NOFOLLOW);
  if(child>=0){DIR* contents=fdopendir(child);assert(contents);while(auto* e=readdir(contents)){
   std::string name(e->d_name);if(name!="."&&name!="..")assert(unlinkat(child,name.c_str(),0)==0);}
   closedir(contents);assert(unlinkat(fd,"ai-mmo-loot-once",AT_REMOVEDIR)==0);
  }else unlinkat(fd,"ai-mmo-loot-once",0);
  close(fd);assert(rmdir(path)==0);}
};
int main(){
 auto r=Fixture();assert(Valid(r,1001,Selected));Request output;
 assert(Decode(Wire(r),101,1001,Selected,output)&&output==r);
 for(auto const& wire:{Wire(r)+"|extra",Wire(r)+"\n",std::string(1025,'x'),std::string("loot1|bad")}){
  auto before=output;assert(!Decode(wire,101,1001,Selected,output)&&output==before);}
 assert(!Decode(Wire(r),102,1001,Selected,output));assert(!Valid(r,31000,Selected));
 for(unsigned change=0;change<13;++change){auto bad=r;
  if(change==0)bad.lease=bad.defeatLease;
  if(change==1)bad.lease="../bad";
  if(change==2){bad.roster[4]=106;bad.roster[3]=106;}
  if(change==3)bad.nativeGeneration=0;
  if(change==4)bad.actorGeneration=9007199254740992ULL;
  if(change==5)bad.count=256;
  if(change==6)bad.slot=16;
  if(change==7)bad.method=5;
  if(change==8)bad.expires=31001;
  if(change==9)bad.defeatAt=2000;
  if(change==10)bad.map=1;
  if(change==11)bad.target=0;
  if(change==12)bad.body=100;
  assert(!Valid(bad,1001,Selected));}
 Mailbox mail;assert(mail.Submit(r,1001,Selected));assert(!mail.Submit(r,1002,Selected));
 unsigned reservations=0;
 assert(mail.Begin(r,1002,true,[&](auto const&){++reservations;return true;}));
 assert(!mail.Begin(r,1003,true,[&](auto const&){++reservations;return true;}));assert(reservations==1);
 for(unsigned change=0;change<9;++change){assert(!mail.Acquired(change==0?31000:1003,change==1?23:22,
  change==2?102:101,change==3?1:36,change==4?45:44,change==5?2:1,r.target,
  change==6?1:0,change==7?119:118,change==8?1:2,99));}
 assert(!mail.Acquired(1003,22,101,36,44,1,r.target+1,0,118,2,99));
 assert(!mail.Acquired(1003,22,101,36,44,1,r.target,0,118,2,0));
 assert(mail.Acquired(1003,22,101,36,44,1,r.target,0,118,2,99));
 assert(!mail.Acquired(1003,22,101,36,44,1,r.target,0,118,2,99));
 mail.Finish(r,1004,"missing");mail.Cancel(r.lease,1004);
 assert(mail.Read()->phase=="completed"&&mail.Read()->itemGuid==99);
 Mailbox cancelled;assert(cancelled.Submit(r,1001,Selected));cancelled.Cancel(r.lease,1002);
 assert(!cancelled.Begin(r,1003,true,[](auto const&){return true;}));assert(cancelled.Read()->phase=="failed");
 Mailbox uncertain;assert(uncertain.Submit(r,1001,Selected));
 assert(uncertain.Begin(r,1002,true,[](auto const&){return true;}));uncertain.Cancel(r.lease,1003);
 assert(uncertain.Read()->phase=="indeterminate"&&!uncertain.Acquired(1003,22,101,36,44,1,r.target,0,118,2,99));
 Mailbox denied;assert(denied.Submit(r,1001,Selected));
 assert(!denied.Begin(r,1002,false,[](auto const&){assert(false);return true;}));
 Mailbox durability;assert(durability.Submit(r,1001,Selected));
 assert(!durability.Begin(r,1002,true,[](auto const&){return false;}));assert(durability.Read()->phase=="indeterminate");
 TemporaryDirectory directory;{ReplayDirectory store(directory.fd);assert(store.Ready());
  assert(store.Reserve(r,1001,Selected));assert(!store.Reserve(r,1001,Selected));
  auto changed=r;changed.boot=Id(1000);assert(!store.Reserve(changed,1001,Selected));}
 pid_t child=fork();assert(child>=0);if(child==0){ReplayDirectory reopened(directory.fd);
  _exit(reopened.Ready()&&!reopened.Reserve(r,1001,Selected)?0:1);}
 int status;assert(waitpid(child,&status,0)==child&&WIFEXITED(status)&&WEXITSTATUS(status)==0);
 auto concurrent=Fixture(1);std::array<pid_t,2> children{};
 for(auto& c:children){c=fork();assert(c>=0);if(c==0){ReplayDirectory store(directory.fd);_exit(store.Reserve(concurrent,1001,Selected)?0:1);}}
 unsigned winners=0;for(auto c:children){assert(waitpid(c,&status,0)==c&&WIFEXITED(status));winners+=WEXITSTATUS(status)==0;}assert(winners==1);
 for(unsigned failure=1;failure<=2;++failure){auto u=Fixture(10+failure);unsigned calls=0;
  {ReplayDirectory store(directory.fd);assert(!store.Reserve(u,1001,Selected,[&](int d){if(++calls==failure)return -1;return fsync(d);}));}
  ReplayDirectory reopened(directory.fd);assert(!reopened.Reserve(u,1001,Selected));}
 {TemporaryDirectory symlink;assert(symlinkat(directory.path,symlink.fd,"ai-mmo-loot-once")==0);ReplayDirectory deniedStore(symlink.fd);assert(!deniedStore.Ready());}
 {TemporaryDirectory shared;assert(fchmod(shared.fd,0777)==0);ReplayDirectory deniedStore(shared.fd);assert(!deniedStore.Ready());assert(fchmod(shared.fd,0700)==0);}
 {TemporaryDirectory groupWritable;assert(fchmod(groupWritable.fd,0775)==0);
  {ReplayDirectory deniedStore(groupWritable.fd);assert(!deniedStore.Ready());}
  assert(fchmod(groupWritable.fd,0755)==0);ReplayDirectory repaired(groupWritable.fd);assert(repaired.Ready());
  auto afterRepair=Fixture(90);assert(repaired.Reserve(afterRepair,1001,Selected));
  assert(!repaired.Reserve(afterRepair,1001,Selected));}
 Mailbox race;std::atomic<unsigned> submitted{0};std::thread a([&]{submitted+=race.Submit(r,1001,Selected);});
 std::thread b([&]{submitted+=race.Submit(r,1001,Selected);});a.join();b.join();assert(submitted==1);
}
