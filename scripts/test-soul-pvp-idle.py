"""Compile the actual idle reader; proof must not depend on new-match readiness."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
setup = (root / 'scripts/setup-playerbots-runtime.sh').read_text()
apply_once = setup[setup.index('apply_once() {'):setup.index('\n}\n', setup.index('apply_once() {')) + 3]
source = (root / 'runtime/native/AiMmoSoulPvpLua.h').read_text()
binding = source[source.index('inline int ReadSoulWarsongOpportunity('):
                 source.index('inline int ReadSoulWarsongProgress(')]
stub = r'''
#include <cassert>
#include <string>
#include "runtime/native/AiMmoSoulPvp.h"
struct lua_State { bool nil=false;std::string value; };
void lua_pushnil(lua_State* l){l->nil=true;}
namespace ALE { void Push(lua_State* l,std::string const& s){l->value=s;} }
struct Packets { bool pending=false;bool empty()const{return !pending;} };
struct Session { bool bot=true;Packets packets;bool IsBot()const{return bot;}
 Packets const& GetPacketQueue()const{return packets;} };
struct Map { bool bg=false;bool IsBattlegroundOrArena()const{return bg;} };
struct Guid { unsigned GetCounter()const{return 101;} };
struct AI { bool real=false;bool IsRealPlayer()const{return real;} };
struct Player {
 AI ai;Session session;Map map;bool aiPresent=true,connected=true,online=true;
 bool queued=false,bg=false,teleport=false,mapPresent=true,ready=false;
 Guid GetGUID()const{return {};}
 Session* GetSession(){return connected?&session:nullptr;}
 bool IsInWorld()const{return online;}
 bool InBattleground()const{return bg;}
 bool InBattlegroundQueue()const{return queued;}
 bool IsBeingTeleported()const{return teleport;}
 Map* GetMap(){return mapPresent?&map:nullptr;}
};
AI* GET_PLAYERBOT_AI(Player* p){return p->aiPresent?&p->ai:nullptr;}
namespace AiMmoContinuousDuel { bool selected=true;bool Selected(unsigned){return selected;} }
bool SoulWarsongReady(Player* p){return p&&p->ready;}
std::string SoulWarsongSnapshot(Player*){return "7:101:0:25:33:17:1:2:44";}
'''
tests = r'''
int main(){
 Player p;lua_State ready,idle;
 assert(ReadSoulWarsongOpportunity(&ready,&p)==1&&ready.nil);
 assert(ReadSoulWarsongIdle(&idle,&p)==1&&!idle.nil);
 assert(idle.value==SoulWarsongSnapshot(&p));
 assert(!p.ready&&!p.queued&&!p.bg&&!p.session.packets.pending);
 for(int n=0;n<12;++n){
  p=Player{};AiMmoContinuousDuel::selected=true;Player* actor=&p;
  if(n==0)actor=nullptr;
  if(n==1)p.aiPresent=false;
  if(n==2)p.ai.real=true;
  if(n==3)AiMmoContinuousDuel::selected=false;
  if(n==4)p.connected=false;
  if(n==5)p.session.bot=false;
  if(n==6)p.online=false;
  if(n==7)p.queued=true;
  if(n==8)p.bg=true;
  if(n==9)p.session.packets.pending=true;
  if(n==10)p.teleport=true;
  if(n==11)p.mapPresent=false;
  lua_State out;assert(ReadSoulWarsongIdle(&out,actor)==1&&out.nil&&out.value.empty());
 }
 p=Player{};p.map.bg=true;lua_State out;
 assert(ReadSoulWarsongIdle(&out,&p)==1&&out.nil);
}
'''
with tempfile.TemporaryDirectory(prefix='pvp-idle-boundary-') as directory:
    work = Path(directory)
    (work / 'test.cpp').write_text(stub + binding + tests)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror', '-I', str(root),
                    str(work / 'test.cpp'), '-o', str(work / 'test')], check=True)
    subprocess.run([str(work / 'test')], check=True)
    target = work / 'src/LuaEngine/LuaFunctions.cpp'
    target.parent.mkdir(parents=True)
    patch = root / 'runtime/patches/mod-ale-soul-pvp-idle.patch'
    registry = '''static const luaL_Reg PlayerMethods[] = {
    { "ReadSoulWarsongOpportunity", &LuaPlayer::ReadSoulWarsongOpportunity },
    { "QueueSoulWarsong", &LuaPlayer::QueueSoulWarsong },
    { "ReadSoulWarsongProgress", &LuaPlayer::ReadSoulWarsongProgress },
    { "IssueSoulGroupCommand", &LuaPlayer::IssueSoulGroupCommand },
    { "ReadSoulChatAuthority", &LuaPlayer::ReadSoulChatAuthority },
    { nullptr, nullptr }
};
'''
    # Real registries have content on both sides and move as other patches land.
    # A one-line file incorrectly accepts a hunk anchored to the file boundary.
    for offset in (40, 5000):
        original = '// Earlier Lua bindings\n' * offset + registry + '// Later Lua bindings\n'
        target.write_text(original)
        subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, check=True)
        for _ in range(2):
            subprocess.run(['bash', '-c', 'set -euo pipefail\n' + apply_once +
                            '\napply_once "$1" "$2" "$3" "$4"', 'test', str(work),
                            str(patch), 'src/LuaEngine/LuaFunctions.cpp',
                            '{ "ReadSoulWarsongIdle", &LuaPlayer::ReadSoulWarsongIdle }'], check=True)
            assert target.read_text().count('&LuaPlayer::ReadSoulWarsongIdle') == 1
        subprocess.run(['git', 'apply', '--reverse', '--check', str(patch)], cwd=work, check=True)
        subprocess.run(['git', 'apply', '--reverse', str(patch)], cwd=work, check=True)
        assert target.read_text() == original
    # Do not silently install against a mismatched prerequisite registry.
    target.write_text(original.replace('&LuaPlayer::QueueSoulWarsong', '&LuaPlayer::ChangedQueue'))
    rejected = subprocess.run(['git', 'apply', '--check', str(patch)], cwd=work, capture_output=True)
    assert rejected.returncode != 0
assert '"$PROJECT_ROOT/runtime/patches/mod-ale-soul-pvp-idle.patch"' in setup
assert "'{ \"ReadSoulWarsongIdle\", &LuaPlayer::ReadSoulWarsongIdle }'" in setup
print('Actual native idle reader, unchanged admission, transition fencing and registration PASS')
