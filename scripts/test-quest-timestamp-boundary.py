"""Exercise the actual quest Lua binding with ALE's 64-bit userdata semantics."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
header = (root / 'runtime/native/AiMmoQuestExecutionLua.h').read_text()
# Revoke is unrelated to this read-only boundary. Compile the actual reader and
# its helpers, not a copy of the conversion we expect it to use.
binding = header[header.index('inline int ReadOwnedQuestExecution'):]
prefix = header[header.index('namespace LuaPlayer'):header.index('inline int RevokeOwnedQuestExecution')]
source = r'''
#include <cassert>
#include <cstdint>
#include <limits>
#include <optional>
#include <string>
#include <variant>
#include <vector>
#include <array>
struct Userdata { uint64_t value; };
using Value = std::variant<std::monostate, std::string, double, Userdata>;
struct lua_State { std::vector<Value> stack; std::string command="exact-request"; };
void lua_pushnil(lua_State* L) { L->stack.emplace_back(std::monostate{}); }
void lua_pushnumber(lua_State* L, double n) { L->stack.emplace_back(n); }
void lua_pushstring(lua_State* L, const char* s) { L->stack.emplace_back(std::string(s)); }
void lua_newtable(lua_State*) {} void lua_setfield(lua_State*,int,const char*) {} void lua_rawseti(lua_State*,int,int) {}
namespace ALE {
template<class T> T CHECKVAL(lua_State* L,int) { return L->command; }
// ALE delegates unsigned long to unsigned long long; both push userdata, not
// a Lua number. This is the production overload behavior the old mocks missed.
void Push(lua_State* L, unsigned long long n) { L->stack.emplace_back(Userdata{n}); }
void Push(lua_State* L, unsigned long n) { Push(L,static_cast<unsigned long long>(n)); }
void Push(lua_State* L, double n) { lua_pushnumber(L,n); }
void Push(lua_State* L, const char* s) { lua_pushstring(L,s); }
}
namespace AiMmoQuestActivity {
struct Request { std::string commitment="lease"; uint64_t quest=1,expires=1800000300000; };
std::optional<Request> Parse(std::string const& s) { return s=="exact-request" ? std::optional<Request>(Request{}) : std::nullopt; }
const char* AcquisitionStageName(int) { return "admitted_not_executed"; }
}
struct Trace { uint64_t observed=0,giver=0,entry=0;int distanceMilli=-1,stage=0;std::array<uint32_t,8> counts{}; };
struct Activity {
 uint64_t cleared=1792990000123,completed=1792990000456;std::string phase="retired";
 int reads=0;
 const char* Observe(AiMmoQuestActivity::Request const&) { ++reads;return phase.c_str(); }
 const char* ObserveRetirementReason(AiMmoQuestActivity::Request const&) { return "objective_poi_unavailable"; }
 uint64_t ObserveObjectiveClearAt(AiMmoQuestActivity::Request const&) { return cleared; }
 uint64_t ObserveObjectiveCompleteAt(AiMmoQuestActivity::Request const&) { return completed; }
 std::optional<Trace> ObserveAcquisition(AiMmoQuestActivity::Request const&) { return {}; }
};
struct AI { bool real=false;Activity questActivity;bool IsRealPlayer(){return real;} };
struct Session { bool bot=true;bool IsBot(){return bot;} };
struct Player { AI ai;Session session;bool world=true;bool IsInWorld(){return world;}Session* GetSession(){return &session;} };
AI* GET_PLAYERBOT_AI(Player* p) { return &p->ai; }
''' + prefix + binding + r'''
int main() {
 Player p;
 for (uint64_t stamp : {uint64_t(0),uint64_t(1),uint64_t(1792990000123),uint64_t(9007199254740991)}) {
  p.ai.questActivity.cleared=p.ai.questActivity.completed=stamp;
  lua_State L;int before=p.ai.questActivity.reads;
  assert(LuaPlayer::ReadOwnedQuestExecution(&L,&p)==5 && L.stack.size()==5);
  assert(p.ai.questActivity.reads==before+1);
  assert(std::get<std::string>(L.stack[0])=="retired");
  assert(std::get<std::string>(L.stack[1])=="objective_poi_unavailable");
  assert(std::holds_alternative<std::monostate>(L.stack[3]));
  for (int index : {2,4}) {
   assert(std::holds_alternative<double>(L.stack[index]) && "quest timestamps must cross ALE as numbers, not userdata");
   assert(std::get<double>(L.stack[index])==double(stamp));
   assert(uint64_t(std::get<double>(L.stack[index]))==stamp);
  }
 }
 for (uint64_t stamp : {uint64_t(9007199254740992),std::numeric_limits<uint64_t>::max()}) {
  p.ai.questActivity.cleared=p.ai.questActivity.completed=stamp;lua_State L;
  assert(LuaPlayer::ReadOwnedQuestExecution(&L,&p)==5);
  assert(std::holds_alternative<std::monostate>(L.stack[2]));
  assert(std::holds_alternative<std::monostate>(L.stack[4]));
 }
 for (int invalid=0;invalid<5;++invalid) {
  p.world=true;p.session.bot=true;p.ai.real=false;lua_State L;Player* actor=&p;
  if(invalid==0)actor=nullptr;
  if(invalid==1)L.command="wrong-request";
  if(invalid==2)p.world=false;
  if(invalid==3)p.session.bot=false;
  if(invalid==4)p.ai.real=true;
  int before=p.ai.questActivity.reads;
  assert(LuaPlayer::ReadOwnedQuestExecution(&L,actor)==1);
  assert(L.stack.size()==1 && std::holds_alternative<std::monostate>(L.stack[0]));
  assert(p.ai.questActivity.reads==before);
 }
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-quest-timestamps-') as directory:
    path = Path(directory)
    (path / 'boundary.cpp').write_text(source)
    subprocess.run(['c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                    str(path / 'boundary.cpp'), '-o', str(path / 'boundary')], check=True)
    subprocess.run([str(path / 'boundary')], check=True)
print('Actual quest binding: numeric timestamps, exact safe range and read-only identity gates PASS')
