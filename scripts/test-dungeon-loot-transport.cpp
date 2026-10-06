#include "../runtime/native/AiMmoDungeonLootConsent.h"
#include <cassert>
#include <iostream>
int main(){std::string line;unsigned count=0;
 while(std::getline(std::cin,line)){AiMmoDungeonLoot::Request r;
  assert(AiMmoDungeonLoot::Decode(line,101,2000,[](uint32_t n){return n>=101&&n<=200;},r));
  assert(AiMmoDungeonLoot::Wire(r)==line);
  assert(r.target==0xf130000284000064ULL&&r.phase==1&&r.targetPhase==3&&r.defeatAt==1000&&r.expires==31000);
  assert(r.lease!=r.defeatLease&&r.roster[0]==101&&r.roster[4]==105);
  if(count==1)assert(r.slot==15&&r.count==255&&r.method==0);
  if(count==2)assert(r.nativeGeneration==9007199254740991ULL&&r.actorGeneration==9007199254740991ULL);
  ++count;}
 assert(count==3);std::cout<<"Canonical TypeScript-to-native independent loot wire PASS; not gameplay proof\n";
}
