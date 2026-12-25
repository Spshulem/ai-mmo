"""Compile the production native cancellation ledger and exercise replay faults."""
from pathlib import Path
import subprocess
import tempfile

source = r'''
#include "AiMmoQuestControl.h"
#include <cassert>
using namespace AiMmoQuestControl;
int main(){
 std::string id="11111111-1111-4111-8111-111111111111";
 std::string commit="22222222-2222-4222-8222-222222222222";
 std::string boot="33333333-3333-4333-8333-333333333333";
 std::string command="cancel "+id+" "+commit+" "+boot+" 29 7 70 2 12 50 10000 20000";
 auto parsed=Parse(command);assert(parsed);
 for(auto text:{command+" extra",command+"\nextra",std::string("cancel invalid"),std::string(513,'x')}) assert(!Parse(text));
 for(auto suffix:{"29 7 70 2 12 50 10000 10000","29 7 70 2 12 50 10000 50000","29 0 70 2 12 50 10000 20000", "29 7 70 2 4294967296 50 10000 20000", "9007199254740992 7 70 2 12 50 10000 20000", "29 07 70 2 12 50 10000 20000"})
  assert(!Parse("cancel "+id+" "+commit+" "+boot+" "+suffix));
 Ledger ledger;int cleared=0;auto clear=[&](){++cleared;};
 assert(ledger.Cancel(*parsed,11000,false,70,50,12,commit,clear));assert(cleared==1);
 assert(ledger.Revoked(commit));assert(!ledger.Revoked(boot));
 // The action checks Revoked before applying any delayed tagged focus.
 for(int n=0;n<100;++n){assert(ledger.Revoked(commit));assert(ledger.Cancel(*parsed,12000,false,70,50,0,"",clear));}
 assert(cleared==1 && ledger.latest->observed==11000);
 auto changed=*parsed;changed.quest=13;changed.identity+="changed";
 assert(!ledger.Cancel(changed,12000,false,70,50,13,commit,clear));assert(cleared==1);
 for(int mode=0;mode<6;++mode){
  Ledger denied;
  assert(!denied.Cancel(*parsed,mode==0?20001:11000,mode==1,mode==2?71:70,mode==3?51:50,
                       mode==4?13:12,mode==5?boot:commit,clear));
  assert(!denied.Revoked(commit));
 }
 Ledger unowned;assert(!unowned.Cancel(*parsed,11000,false,70,50,12,"",clear));
 Ledger idle;assert(!idle.Cancel(*parsed,11000,false,70,50,0,"",clear));assert(cleared==1);
 // A fresh cancellation can attest already-clear only after prior revocation.
 auto second=*parsed;second.cancellation=boot;second.identity="second";
 assert(ledger.Cancel(second,12000,false,70,50,0,"",clear));assert(cleared==1);
 assert(ledger.latest->result=="already_clear");
 assert(ledger.Snapshot(0).find("tagged_focus_revoked=1")!=std::string::npos);
 assert(ledger.Snapshot(99).find("selected_quest_id=99")!=std::string::npos);
 for(int n=0;n<128;++n){auto request=*parsed;request.cancellation=std::to_string(n);request.identity=request.cancellation;
  ledger.Cancel(request,11000,true,70,50,0,"",clear);}
 auto full=*parsed;full.cancellation="full";full.identity="full";
 assert(!ledger.Cancel(full,11000,false,70,50,12,commit,clear));
 assert(ledger.latest->result=="capacity" && ledger.Revoked(commit) && cleared==1);
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-native-cancellation-") as directory:
    root=Path(directory)
    (root/"test.cpp").write_text(source)
    subprocess.run(["c++","-std=c++17","-Wall","-Wextra","-Werror","-I",
                    str(Path(__file__).resolve().parents[1]/"runtime/native"),str(root/"test.cpp"),"-o",str(root/"test")],check=True)
    subprocess.run([str(root/"test")],check=True)
print("Native cancellation identity, revocation and replay regression: PASS")
