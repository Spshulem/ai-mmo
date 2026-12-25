#include "../runtime/native/AiMmoSoulPvp.h"
#include <cassert>
struct Packets { bool pending=false; bool empty() const { return !pending; } };
struct Session { bool bot=true; Packets packets; bool IsBot() const { return bot; } Packets& GetPacketQueue() { return packets; } };
struct Player {
    Session session; bool online=true,queued=false,bg=false,connected=true;
    Session* GetSession() { return connected ? &session : nullptr; }
    bool IsInWorld() const { return online; }
    bool InBattleground() const { return bg; }
    bool InBattlegroundQueue() const { return queued; }
};
int main() {
    using namespace AiMmoSoulPvp;
    Player p; assert(NativeIdle(&p)); assert(!NativeIdle<Player>(nullptr));
    p.session.packets.pending=true; assert(!NativeIdle(&p)); p.session.packets.pending=false;
    p.queued=true; assert(!NativeIdle(&p)); p.queued=false;
    p.bg=true; assert(!NativeIdle(&p)); p.bg=false;
    p.online=false; assert(!NativeIdle(&p)); p.online=true;
    p.session.bot=false; assert(!NativeIdle(&p)); p.session.bot=true;
    p.connected=false; assert(!NativeIdle(&p)); p.connected=true;
    assert(NativeIdle(&p));
    assert(Selected("1,2","3,4",1,0));
    assert(Selected("1,2","3,4",4,1));
    assert(!Selected("1,2","3,4",1,1));
    assert(!Selected("1,2","3,4",4,0));
    assert(!Selected("1","2",1,2));
    assert(!Selected("","",1,0));
    assert(!Selected("1","1",1,0));
    assert(!Selected("1,01","2",1,0));
    assert(!Selected("1,","2",1,0));
    assert(!Selected("1, 2","3",1,0));
    assert(!Selected("1,0","3",1,0));
    assert(!Selected("1,4294967296","3",1,0));
    assert(Selected("1,2,3,4,5,6,7,8,9,10","11",10,0));
    assert(!Selected("1,2,3,4,5,6,7,8,9,10,12","11",10,0));
    assert(!Selected("1","bad",1,0));
    assert(!Selected("1","-2",1,0));
    for(unsigned level:{10,11,19}) {
        assert(PilotEligible("1","2",true,1,0,level));
        assert(PilotEligible("1","2",true,2,1,level));
        assert(!PilotEligible("1","2",false,1,0,level));
        assert(!PilotEligible("1","2",true,1,1,level));
        assert(!PilotEligible("1","2",true,3,0,level));
    }
    for(unsigned level:{0,9,20,49,50,59,60,80})assert(!PilotEligible("1","2",true,1,0,level));
    assert(!PilotEligible("1,2,3,4,5,6,7,8,9,10,12","11",true,1,0,10));
    assert(!PilotEligible("1","1",true,1,0,10));
}
