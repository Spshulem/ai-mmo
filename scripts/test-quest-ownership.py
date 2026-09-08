"""Exercise the exact tagged-focus patch body against native boundary fixtures."""
from pathlib import Path
import subprocess
import tempfile

patch = (Path(__file__).resolve().parents[1] /
         "runtime/patches/mod-playerbots-quest-ownership.patch").read_text()
block = next(part for part in patch.split("@@") if "std::string commitment;" in part)
body = "\n".join(line[1:] for line in block.splitlines()
                 if line.startswith(("+", " ")) and not line.startswith("+++"))
source = r'''
#include <cassert>
#include <string>
#include <variant>
using uint32=unsigned;
struct Quest{} quest;
struct Manager { Quest* GetQuestTemplate(uint32 id){return id==12?&quest:nullptr;} } manager;
auto* sObjectMgr=&manager;
struct Player {void Whisper(const std::string&,int,Player*){}};
constexpr int LANG_UNIVERSAL=0;
struct NewRpgInfo {
 struct DoQuest {uint32 questId=0;std::string commitmentId;};
 std::variant<int,DoQuest> data{0};
 void ChangeToDoQuest(uint32 id,const Quest*){data=DoQuest{id,{}};}
};
struct BotAI{NewRpgInfo rpgInfo;};
struct Event{std::string text;std::string getParam(){return text;}};
struct PlayerbotChatHandler {
 explicit PlayerbotChatHandler(Player*){}
 uint32 extractQuestId(const std::string& text){try{return std::stoul(text);}catch(...){return 0;}}
};
bool execute(Player* owner,Player* bot,BotAI* botAI,Event event){
''' + body + r'''
 return true;
 }
 return false;
}
int main(){
 Player bot,human;BotAI ai;
 std::string id="11111111-1111-4111-8111-111111111111";
 auto focus=[&](std::string text,Player* owner){return execute(owner,&bot,&ai,{text});};
 assert(focus("12 @"+id,&bot));
 assert(std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId==id);
 for(std::string text:{std::string("12 @bad"),"12 @"+id+"x","12 @"+id+" @"+id,"x12 @"+id," @"+id,"12345678901 @"+id,"4294967296 @"+id,"012 @"+id}){
  assert(!focus(text,&bot));
  assert(std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId==id);
 }
 assert(!focus("12 @"+id,&human));
 assert(!focus("13 @"+id,&bot));
 assert(focus("12",&human));
 assert(std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId.empty());
 assert(focus("12 @"+id,&bot));
 ai.rpgInfo.ChangeToDoQuest(12,&quest);
 assert(std::get<NewRpgInfo::DoQuest>(ai.rpgInfo.data).commitmentId.empty());
 ai.rpgInfo.data=0;assert(!std::get_if<NewRpgInfo::DoQuest>(&ai.rpgInfo.data));
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-quest-ownership-") as directory:
    root=Path(directory)
    (root/"test.cpp").write_text(source)
    subprocess.run(["c++","-std=c++17","-Wall","-Wextra","-Werror",str(root/"test.cpp"),"-o",str(root/"test")],check=True)
    subprocess.run([str(root/"test")],check=True)
print("Native quest ownership regression: PASS")
