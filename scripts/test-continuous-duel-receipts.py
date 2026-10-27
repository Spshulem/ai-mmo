"""Exercise the production native receipt hooks with native-shaped bodies."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
player = r'''
#pragma once
#include "AiMmoContinuousDuel.h"
#include <memory>
constexpr int PLAYER_DUEL_ARBITER=1;
struct Guid {uint64_t id=0;uint64_t GetRawValue()const{return id;}uint32_t GetCounter()const{return id;}
 explicit operator bool()const{return id!=0;}bool operator==(Guid const& g)const{return id==g.id;}};
struct NativeGeneration {uint64_t value=0;uint64_t Generation()const{return value;}};
struct Player;
struct Duel {Player* Opponent=nullptr;};
struct Player {
 Guid id,flag;unsigned map=0,phase=1;void* mapObject=(void*)1;
 NativeGeneration soulChatAuthority;AiMmoContinuousDuel::Ledger soulDuel;std::unique_ptr<Duel> duel;
 Guid GetGUID()const{return id;}Guid GetGuidValue(int)const{return flag;}void* GetMap()const{return mapObject;}
 unsigned GetMapId()const{return map;}unsigned GetPhaseMask()const{return phase;}
};
'''
source = r'''
#include "AiMmoContinuousDuelReceipt.h"
#include <cassert>
using namespace AiMmoContinuousDuel;
char const* boot="00000000-0000-4000-8000-000000000004";
void setup(Player& a,Player& b) {
 a.id={1};b.id={2};a.flag=b.flag={1234};a.soulChatAuthority.value=11;b.soulChatAuthority.value=12;
 a.duel=std::make_unique<Duel>(Duel{&b});b.duel=std::make_unique<Duel>(Duel{&a});
 Request r{"00000000-0000-4000-8000-000000000001","00000000-0000-4000-8000-000000000002",
 "00000000-0000-4000-8000-000000000003",boot,1,2,0,1,1,11,12,Now()+10000};
 a.soulDuel=Ledger{};b.soulDuel=Ledger{};assert(a.soulDuel.Admit(r,Now(),true));
 std::swap(r.lease,r.peerLease);std::swap(r.body,r.peer);std::swap(r.generation,r.peerGeneration);
 assert(b.soulDuel.Admit(r,Now(),true));assert(BindBoot(boot));
}
int main() {
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED","1",1);
 Player a,b;setup(a,b);
 NativeStarted(&a,&b);assert(a.soulDuel.phase=="admitted");
 NativeDamageFinish(&a);assert(!a.soulDuel.damageFinish);
 NativeRequested(&a,&b);assert(a.soulDuel.arbiter==1234&&b.soulDuel.phase=="requested");
 NativeStarted(&a,&b);assert(a.soulDuel.phase=="started"&&b.soulDuel.startedAt);
 NativeDamageFinish(&a);assert(a.soulDuel.damageFinish&&b.soulDuel.damageFinish);
 NativeEnded(&a,&b,1);assert(a.soulDuel.phase=="completed"&&a.soulDuel.winner==2);
 auto ended=a.soulDuel.endedAt;NativeEnded(&a,&b,1);assert(a.soulDuel.endedAt==ended);
 setup(a,b);NativeRequested(&a,&b);NativeStarted(&a,&b);NativeEnded(&a,&b,1);
 assert(a.soulDuel.phase=="failed"&&!a.soulDuel.damageFinish); // A forfeit is not a fought win.
 setup(a,b);b.soulChatAuthority.value=13;NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 b.soulChatAuthority.value=12;b.flag={999};NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 b.flag={1234};b.mapObject=(void*)2;NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 b.mapObject=(void*)1;b.phase=3;NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 b.phase=1;BindBoot("00000000-0000-4000-8000-000000000005");
 NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 assert(CurrentNativePair(&a,&b,Now(),false)); // Cleanup can cancel only the exact predecessor pair.
 BindBoot(boot);setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED","0",1);
 NativeRequested(&a,&b);assert(a.soulDuel.phase=="admitted");
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_ENABLED","1",1);
 setup(a,b);NativeRequested(&a,&b);a.flag=b.flag={5678};
 assert(!CurrentNativePair(&a,&b,Now(),false)); // Never cancel a later duel with the same bodies.
}
'''
with tempfile.TemporaryDirectory(prefix="ai-mmo-duel-receipt-") as directory:
    fixture = Path(directory)
    (fixture / "Player.h").write_text(player)
    (fixture / "hooks.cpp").write_text(source)
    subprocess.run(["c++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-I", str(fixture),
                    "-I", str(root / "runtime/native"), str(fixture / "hooks.cpp"),
                    "-o", str(fixture / "hooks")], check=True)
    subprocess.run([str(fixture / "hooks")], check=True)
print("Native exact-pair duel request/start/damage/end receipts PASS")
