"""Native-shaped owner pulse and exact installer tests; not gameplay proof."""
from pathlib import Path
import runpy
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
base = runpy.run_path(str(root / 'scripts/test-dungeon-queue-native.py'))
stub = base['stub'].replace('#include "AiMmoDungeonAuthority.h"', '#include "AiMmoDungeonMailbox.h"')
stub = stub.replace('constexpr unsigned CMSG_LFG_JOIN=54;', 'constexpr unsigned CMSG_LFG_JOIN=54,CMSG_LFG_LEAVE=55;')
stub = stub.replace('struct AI {', 'struct Player;\nstruct AI {\n Player* player=nullptr; Player* GetBot()const{return player;}')
stub = stub.replace('AiMmoDungeonAuthority::Ledger soulDungeon;',
                    'AiMmoDungeonAuthority::Ledger soulDungeon; AiMmoDungeonAuthority::Mailbox soulDungeonMail;')
stub = stub.replace('#define GET_PLAYERBOT_AI', 'using PlayerbotAI=AI;\n#define GET_PLAYERBOT_AI')
stub = stub.replace('bool locked=false,queued=false;', 'bool locked=false,queued=false; unsigned state=0;')
stub = stub.replace('return queued?1:0;', 'return queued?1:state;')
test = r'''
#include "AiMmoDungeonMailboxNative.h"
#include <cassert>
using namespace AiMmoDungeonAuthority;
std::string Id(unsigned n){auto s=std::to_string(n);return "00000000-0000-4000-8000-"+std::string(12-s.size(),'0')+s;}
Request Fixture(unsigned serial=0){Request r;r.run=Id(100+serial);r.dispatch=Id(200+serial);r.boot=Id(3);
 r.body=10;r.dungeon=6;r.map=36;r.expires=AiMmoContinuousDuel::Now()+200000;
 for(unsigned i=0;i<5;++i){r.roster[i]={10+i,i==0?2u:i==1?4u:8u,50+i,Id(1000+serial*5+i)};}
 return r;}
void Initialize(Player& p,unsigned i){p.body=10+i;p.soulChatAuthority.value=50+i;p.ai.role=i==0?2u:i==1?4u:8u;p.ai.player=&p;}
void Submit(Player& p,Request r){r.body=p.body;assert(p.soulDungeonMail.Submit(r,AiMmoContinuousDuel::Now(),p.body,
 p.soulChatAuthority.Generation(),r.boot,AiMmoContinuousDuel::Selected));}
int main(){
 std::string cohort;for(unsigned i=1;i<=100;++i){if(i>1)cohort+=",";cohort+=std::to_string(i);}
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);setenv("AI_MMO_SOUL_DUNGEON_ENABLED","1",1);
 assert(AiMmoContinuousDuel::BindBoot(Id(3)));unsigned reservations=0;
 auto reserve=[&](Request const&,Member const&){++reservations;return true;};
 Player actors[5];auto r=Fixture();
 for(unsigned i=0;i<5;++i){Initialize(actors[i],i);Submit(actors[i],r);}
 Pulse(nullptr);
 assert(actors[0].soulDungeonMail.Command(r.roster[0].lease,50,false));
 PulseWithReserve(&actors[0].ai,reserve);
 assert(actors[0].soulDungeonMail.Read()->phase=="admitted" && reservations==0);
 for(unsigned i=1;i<5;++i)PulseWithReserve(&actors[i].ai,reserve);
 for(unsigned i=0;i<5;++i){auto& p=actors[i];assert(p.soulDungeonMail.Command(r.roster[i].lease,50+i,false));
  PulseWithReserve(&p.ai,reserve);assert(p.soulDungeonMail.Read()->phase=="queued");
  assert(p.session.packets.size()==1&&p.session.packets[0]->opcode==CMSG_LFG_JOIN);}
 assert(reservations==5);assert(NativeGate().AllowsProposal({{10,11,12,13,14}},6,AiMmoContinuousDuel::Now(),r.boot));
 // Refresh handles incoming exact packets, then authoritative queued/proposal
 // state. It never reuses empty-queue pre-admission readiness after dispatch.
 for(auto& p:actors)PulseWithReserve(&p.ai,reserve);
 assert(reservations==5);
 manager.state=lfg::LFG_STATE_QUEUED;manager.selected={6};
 for(auto& p:actors){p.session.packets.clear();PulseWithReserve(&p.ai,reserve);assert(p.soulDungeonMail.Read()->phase=="queued");}
 manager.state=lfg::LFG_STATE_PROPOSAL;
 assert(actors[1].soulDungeonMail.Command(r.roster[1].lease,51,true,[](Request const& exact){NativeGate().Withdraw(exact);}));
 assert(!NativeGate().AllowsProposal({{10,11,12,13,14}},6,AiMmoContinuousDuel::Now(),r.boot));
 PulseWithReserve(&actors[1].ai,reserve);
 assert(actors[1].soulDungeonMail.Read()->phase=="cancelled");
 assert(actors[1].session.packets.size()==1&&actors[1].session.packets[0]->opcode==CMSG_LFG_LEAVE);
 PulseWithReserve(&actors[1].ai,reserve);assert(actors[1].session.packets.size()==1);
 for(unsigned i:{0u,2u,3u,4u}){PulseWithReserve(&actors[i].ai,reserve);assert(actors[i].soulDungeonMail.Read()->phase=="failed");}
 // A cancellation before admission cannot be republished by a late owner.
 manager.state=lfg::LFG_STATE_NONE;manager.selected.clear();
 Player cancelled;Initialize(cancelled,0);auto next=Fixture(1);Submit(cancelled,next);
 assert(cancelled.soulDungeonMail.Command(next.roster[0].lease,50,true,[](Request const& exact){NativeGate().Withdraw(exact);}));
 PulseWithReserve(&cancelled.ai,reserve);assert(cancelled.soulDungeonMail.Read()->phase=="cancelled");
 assert(cancelled.session.packets.empty()&&reservations==5);
 // Actual owner protection and boot changes deny before reservation.
 for(unsigned mode=0;mode<7;++mode){Player p;Initialize(p,0);auto exact=Fixture(10+mode);Submit(p,exact);
  if(mode==0)p.ai.master=true;
  if(mode==1)p.ai.role=4;
  if(mode==2)p.fault=4;
  if(mode==3)p.soulChatAuthority.value=99;
  if(mode==4)AiMmoContinuousDuel::BindBoot(Id(99));
  if(mode==5)p.session.loggingOut=true;
  if(mode==6)p.fault=14;
  PulseWithReserve(&p.ai,reserve);assert(p.soulDungeonMail.Read()->phase=="denied"||p.soulDungeonMail.Read()->phase=="failed");
  assert(p.session.packets.empty()&&reservations==5);AiMmoContinuousDuel::BindBoot(Id(3));}
 Player expired;Initialize(expired,0);auto expiredRequest=Fixture(20);expiredRequest.expires=AiMmoContinuousDuel::Now()-1;
 assert(expired.soulDungeonMail.Submit(expiredRequest,expiredRequest.expires-1,10,50,expiredRequest.boot,AiMmoContinuousDuel::Selected));
 PulseWithReserve(&expired.ai,reserve);assert(expired.soulDungeonMail.Read()->phase=="expired");
 assert(expired.session.packets.empty()&&reservations==5);
 // Completed preparation cannot commandeer an in-instance actor or send LEAVE.
 Player inInstance;Initialize(inInstance,0);auto exact=Fixture(30);Submit(inInstance,exact);
 inInstance.soulDungeonMail.Process([&](Mailbox::View& v){v.phase="queued";v.queuedAt=AiMmoContinuousDuel::Now();});
 inInstance.map.dungeon=true;PulseWithReserve(&inInstance.ai,reserve);
 assert(inInstance.soulDungeonMail.Read()->phase=="preparation_ended"&&inInstance.session.packets.empty());
 // Exact selected content is required while queued; empty and multi-content
 // selectors, invalid LFG states and consumed packet gaps fail closed.
 Player ready;Initialize(ready,0);auto queued=Fixture(40);auto now=AiMmoContinuousDuel::Now();
 manager.state=lfg::LFG_STATE_QUEUED;manager.selected={6};assert(ReadyWhileQueued(&ready,queued,now,now));
 manager.selected={6,7};assert(!ReadyWhileQueued(&ready,queued,now,now));
 manager.selected={7};assert(!ReadyWhileQueued(&ready,queued,now,now));
 manager.selected.clear();manager.state=lfg::LFG_STATE_NONE;
 assert(!ReadyWhileQueued(&ready,queued,now,now));ready.session.QueuePacket(new WorldPacket(CMSG_LFG_JOIN));
 assert(ReadyWhileQueued(&ready,queued,now,now));assert(!ReadyWhileQueued(&ready,queued,now+5001,now));
}
'''
with tempfile.TemporaryDirectory(prefix='aimmo-dungeon-mailbox-native-') as directory:
    work = Path(directory)
    (work / 'AiMmoDungeonRole.h').write_text(stub)
    for name in ['AiMmoDungeonReadiness.h','AiMmoDungeonQueue.h','AiMmoDungeonMailboxNative.h']:
        (work / name).write_text((root / 'runtime/native' / name).read_text())
    for name in ['WorldPacket.h','Opcodes.h']:
        (work / name).write_text('#pragma once\n')
    (work / 'test.cpp').write_text(test)
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-I',str(work),
                    '-I',str(root / 'runtime/native'),str(work / 'test.cpp'),'-o',str(work / 'test')],check=True)
    subprocess.run([str(work / 'test')],check=True)
    fixtures={
      'src/server/game/Entities/Player/Player.h': '#include "AiMmoDungeonAuthority.h"\n    AiMmoDungeonAuthority::Ledger soulDungeon;\n',
      'src/LuaEngine/LuaFunctions.cpp': '#include "AiMmoDungeonQueue.h"\n    { "ReadSoulDungeonObservation", &LuaPlayer::ReadSoulDungeonObservation },\n',
      'src/Bot/PlayerbotAI.cpp': '#include "AiMmoContinuousDuelNative.h"\nvoid PlayerbotAI::UpdateAI(uint32 elapsed, bool minimal)\n{\n    if (!bot) return;\n}\n',
    }
    for path,contents in fixtures.items():
        target=work/path;target.parent.mkdir(parents=True,exist_ok=True);target.write_text(contents)
    for name in ['azerothcore-dungeon-mailbox.patch','mod-ale-dungeon-mailbox.patch','mod-playerbots-dungeon-mailbox.patch']:
        patch=root/'runtime/patches'/name
        subprocess.run(['git','apply','--unidiff-zero','--check',str(patch)],cwd=work,check=True)
        subprocess.run(['git','apply','--unidiff-zero',str(patch)],cwd=work,check=True)
        subprocess.run(['git','apply','--unidiff-zero','--reverse','--check',str(patch)],cwd=work,check=True)
    owner=(work/'src/Bot/PlayerbotAI.cpp').read_text()
    assert owner.index('AiMmoDungeonAuthority::Pulse(this);')<owner.index('if (!bot) return;')
    lua=(root/'runtime/native/AiMmoDungeonMailboxLua.h').read_text()
    for forbidden in ['QueuePacket(', 'sLFGMgr', 'GetMap()', 'GetRoles()', 'soulDungeon.Admit', 'RefreshNative(']:
        assert forbidden not in lua,forbidden
print('Owner-thread admission/refresh/one-shot queue/cancel/protected-instance and exact installer checks PASS')
