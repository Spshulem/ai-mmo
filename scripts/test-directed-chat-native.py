"""Exercise the actual native speech boundary with deterministic native doubles."""
from pathlib import Path
import subprocess
import tempfile

root=Path(__file__).resolve().parents[1]
header=(root/'runtime/native/AiMmoChatDeliveryLua.h').read_text()
binding=header[header.index('namespace AiMmoChatDelivery'):]
subprocess.run(['git','apply','--numstat',str(root/'runtime/patches/mod-ale-directed-chat-witness.patch')],check=True)
source=r'''
#include "AiMmoContinuousDuel.h"
#include <cassert>
#include <cmath>
#include <map>
#include <sstream>
#include <variant>
using uint64=uint64_t;
constexpr int LANG_UNIVERSAL=0,CHAT_MSG_WHISPER=7;
struct Guid {uint32_t value;uint32_t GetCounter()const{return value;}};
struct Session{bool bot=true;bool IsBot(){return bot;}};
struct Social{bool ignored=false;bool HasIgnore(Guid){return ignored;}};
struct Authority{uint64_t value=7;uint64_t Generation(){return value;}};
struct Player;
struct Unit{virtual Player* ToPlayer(){return nullptr;}virtual ~Unit()=default;};
struct WorldPacket{};
struct Player:Unit{
 uint32_t id=10,map=0,instance=0,phase=1,team=0;bool world=true,speaks=true,whispers=true,near=true,visible=true;
 int direct=0,say=0;Session session;Social social;Authority soulChatAuthority;
 Player* ToPlayer()override{return this;}Guid GetGUID(){return{id};}bool IsInWorld(){return world;}
 Session* GetSession(){return &session;}bool CanSpeak(){return speaks;}bool isAcceptWhispers(){return whispers;}
 Social* GetSocial(){return &social;}uint32_t GetMapId(){return map;}uint32_t GetInstanceId(){return instance;}
 uint32_t GetPhaseMask(){return phase;}uint32_t GetTeamId(){return team;}
 bool IsWithinDistInMap(Player*,float){return near;}bool CanSeeOrDetect(Player*){return visible;}
 void SendDirectMessage(WorldPacket*){++direct;}void Say(std::string const&,int){++say;}
};
struct AI{bool real=false;bool IsRealPlayer(){return real;}} ai;
AI* GET_PLAYERBOT_AI(Player*){return &ai;}
namespace ChatHandler{void BuildChatPacket(WorldPacket&,int,int,Player*,Player*,std::string const&){} }
using Value=std::variant<std::string,uint64_t,Player*,bool,double>;
struct lua_State{std::map<int,Value> args;std::map<std::string,Value> fields;Value last=false;bool accepted=false,nil=false;};
void lua_newtable(lua_State*){}void lua_pushnil(lua_State* l){l->nil=true;}
void lua_pushstring(lua_State* l,char const* s){l->last=std::string(s);}
void lua_pushnumber(lua_State* l,double n){l->last=n;}void lua_pushboolean(lua_State* l,bool b){l->last=b;}
void lua_setfield(lua_State* l,int,char const* name){l->fields[name]=l->last;}
namespace ALE{
template<class T>T CHECKVAL(lua_State* l,int i){return std::get<T>(l->args.at(i));}
template<class T>T* CHECKOBJ(lua_State* l,int i){return std::get<T*>(l->args.at(i));}
void Push(lua_State* l,bool b){l->accepted=b;}
}
'''+binding+r'''
int main(){
 std::string cohort="10";for(unsigned i=100;i<199;++i)cohort+=","+std::to_string(i);
 setenv("AI_MMO_SOUL_AUTONOMOUS_DUEL_GUIDS",cohort.c_str(),1);
 std::string boot="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002";
 assert(AiMmoContinuousDuel::BindBoot(boot));
 Player sender,recipient;recipient.id=20;recipient.soulChatAuthority.value=8;
 for(auto channel:{std::string("whisper"),std::string("say")}){
  auto before=sender.say+recipient.direct;
  lua_State read;read.args={{2,&recipient},{3,channel}};
  assert(LuaUnit::ReadSoulDirectedChatContext(&read,&sender)==1&&!read.nil);
  assert(sender.say+recipient.direct==before);
  auto snapshot=std::get<std::string>(read.fields["snapshot"]);
  auto now=AiMmoContinuousDuel::Now();
  lua_State send;send.args={{2,&recipient},{3,channel},{4,std::string("fixture speech")},{5,id},{6,snapshot},{7,static_cast<double>(now)}};
  assert(LuaUnit::SendSoulDirectedChat(&send,&sender)==2&&send.accepted&&!send.nil);
  assert(sender.say+recipient.direct==before+1);
  assert(std::get<std::string>(send.fields["decision_id"])==id);
  assert(std::get<std::string>(send.fields["evidence_source"])==(channel=="whisper"?"native_target_whisper_packet":"native_public_say_dispatch"));
  assert(std::get<double>(send.fields["recipient_native_generation"])==8);
  assert(!std::get<bool>(send.fields["client_read_verified"]));
  assert(!send.fields.count("message")&&!send.fields.count("name"));
  for(int change=0;change<14;++change){
   lua_State bad;bad.args=send.args;
   switch(change){case 0:bad.args[5]=std::string("invalid");break;case 1:bad.args[4]=std::string();break;
    case 2:bad.args[4]=std::string(1601,'x');break;case 3:bad.args[6]=std::string("other-scope");break;
    case 4:bad.args[7]=static_cast<double>(now+100000);break;case 5:bad.args[7]=static_cast<double>(now-60000);break;
    case 6:sender.world=false;break;case 7:recipient.world=false;break;case 8:sender.speaks=false;break;
    case 9:sender.soulChatAuthority.value++;break;case 10:recipient.soulChatAuthority.value++;break;
    case 11:sender.session.bot=false;break;case 12:sender.id=30;break;case 13:ai.real=true;break;}
   assert(LuaUnit::SendSoulDirectedChat(&bad,&sender)==2&&!bad.accepted&&bad.nil);
   assert(sender.say+recipient.direct==before+1);
   sender.world=recipient.world=sender.speaks=sender.session.bot=true;sender.id=10;ai.real=false;
   sender.soulChatAuthority.value=7;recipient.soulChatAuthority.value=8;
  }
  if(channel=="whisper"){
   recipient.social.ignored=true;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));recipient.social.ignored=false;
   recipient.whispers=false;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));recipient.whispers=true;
  }else{
   recipient.visible=false;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));recipient.visible=true;
   sender.near=false;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));sender.near=true;
   recipient.phase=2;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));recipient.phase=1;
   recipient.instance=1;assert(!AiMmoChatDelivery::Ready(&sender,&recipient,channel));recipient.instance=0;
  }
  assert(AiMmoContinuousDuel::BindBoot("00000000-0000-4000-8000-000000000003"));
  lua_State stale;stale.args=send.args;LuaUnit::SendSoulDirectedChat(&stale,&sender);assert(!stale.accepted);
  assert(AiMmoContinuousDuel::BindBoot(boot));
 }
 assert(sender.say==1&&recipient.direct==1);
}
'''
with tempfile.TemporaryDirectory(prefix='ai-mmo-directed-chat-') as directory:
    path=Path(directory);(path/'boundary.cpp').write_text(source)
    methods=path/'src/LuaEngine/methods';methods.mkdir(parents=True)
    (methods/'UnitMethods.h').write_text('''// canonical surrounding context
 * Inherits all methods from: [Object], [WorldObject]
 */
namespace LuaUnit
{
    /**
    * Sets a mechanic immunity for the [Unit].
    */
}
''')
    functions=path/'src/LuaEngine/LuaFunctions.cpp'
    names=['StopSpellCast','InterruptSpell','SendChatMessageToPlayer','SendWhisperToPlayer',
           'PerformEmote','EmoteState','CountPctFromCurHealth']
    functions.write_text('// canonical surrounding context\n'+''.join(
        '    { "'+name+'", &LuaUnit::'+name+' },\n' for name in names)+'// following entries\n')
    patch=str(root/'runtime/patches/mod-ale-directed-chat-witness.patch')
    subprocess.run(['git','apply','--check',patch],cwd=path,check=True)
    subprocess.run(['git','apply',patch],cwd=path,check=True)
    subprocess.run(['git','apply','--reverse','--check',patch],cwd=path,check=True)
    assert (methods/'UnitMethods.h').read_text().count('#include "AiMmoChatDeliveryLua.h"')==1
    assert functions.read_text().count('{ "ReadSoulDirectedChatContext",')==1
    assert functions.read_text().count('{ "SendSoulDirectedChat",')==1
    subprocess.run(['c++','-std=c++17','-pthread','-Wall','-Wextra','-Werror','-I'+str(root/'runtime/native'),
                    str(path/'boundary.cpp'),'-o',str(path/'boundary')],check=True)
    subprocess.run([str(path/'boundary')],check=True)
print('Actual native directed speech boundary and rejection matrix: PASS')
