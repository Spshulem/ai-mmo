"""Compile adapter body and verify rejection guards plus native packet contract."""
from pathlib import Path
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
patch = root / "runtime/patches/mod-ale-owned-auction.patch"
compose = (root / "runtime/docker-compose.override.yml").read_text()
example = (root / ".env.example").read_text()
assert 'AC_AI_MMO_OWNED_AUCTION_ENABLED: "${AI_MMO_OWNED_AUCTION_ENABLED:-0}"' in compose
assert 'AI_MMO_OWNED_AUCTION_TRIAL: "${AI_MMO_OWNED_AUCTION_TRIAL:-0}"' in compose
assert "AI_MMO_OWNED_AUCTION_ENABLED=0" in example
assert "AI_MMO_OWNED_AUCTION_TRIAL=0" in example
lines = patch.read_text().splitlines()
start = next(i for i,s in enumerate(lines) if s.startswith("+    // Trusted"))
stop = next(i for i in range(start,len(lines)) if lines[i].startswith("     int GroupInvite"))
body = "\n".join(s[1:] for s in lines[start:stop] if s.startswith("+"))
source = r'''
#include <cassert>
#include <vector>
#include <type_traits>
using uint32=unsigned;
constexpr int HOUR=3600,UNIT_NPC_FLAG_AUCTIONEER=1,ITEM_CLASS_TRADE_GOODS=7,CMSG_AUCTION_SELL_ITEM=123;
struct WorldPacket { std::vector<uint32> fields; WorldPacket(int op,int){assert(op==123);} WorldPacket& operator<<(uint32 n){fields.push_back(n);return *this;} };
struct Session { bool bot=true; int calls=0; std::vector<uint32> fields;
 bool IsBot(){return bot;} void HandleAuctionSellItem(WorldPacket& p){calls++;fields=p.fields;} };
struct Map { bool dungeon=false; bool IsDungeon(){return dungeon;} };
struct Proto { int Class=7; };
struct Item { Proto proto; bool tradable=true; uint32 count=3,slot=23;
 uint32 GetGUID(){return 42;} uint32 GetBagSlot(){return 255;} uint32 GetSlot(){return slot;}
 Proto* GetTemplate(){return &proto;} bool CanBeTraded(){return tradable;}
 uint32 GetEntry(){return 99;} uint32 GetCount(){return count;} };
struct Creature { uint32 spawn=1; uint32 GetSpawnId(){return spawn;} uint32 GetGUID(){return 77;} uint32 GetFaction(){return 1;} };
struct Config { bool enabled=false; template<class T>T GetOption(const char*,bool){return enabled;} } config;
auto sConfigMgr=&config;
struct AuctionHouseMgr { static const int* GetAuctionHouseEntryFromFactionTemplate(uint32){static int entry=1;return &entry;} };
struct AuctionMgr { uint32 deposit=10; uint32 GetAuctionDeposit(const int*,int seconds,Item*,uint32 n){assert(seconds==43200);assert(n==3);return deposit;} } auctionMgr;
auto sAuctionMgr=&auctionMgr;
struct Player { Session session; Map map; Item* owned; Creature* npc; bool combat=false,quest=false,alive=true,world=true,bg=false; uint32 money=1000;
 Session* GetSession(){return &session;} bool IsInWorld(){return world;} bool IsAlive(){return alive;} bool IsInCombat(){return combat;}
 bool InBattleground(){return bg;} Map* GetMap(){return &map;} Creature* GetNPCIfCanInteractWith(uint32,int){return npc;}
 Item* GetItemByGuid(uint32){return owned;} static bool IsInventoryPos(uint32 bag,uint32 slot){return bag==255&&slot>=23;}
 bool HasQuestForItem(uint32){return quest;} uint32 GetMoney(){return money;}
};
struct lua_State { Creature* npc; Item* item; uint32 bid=100,buyout=200; bool result=false; };
namespace ALE {
 template<class T>T* CHECKOBJ(lua_State* l,int){if constexpr(std::is_same_v<T,Creature>)return l->npc;else return l->item;}
 template<class T>T CHECKVAL(lua_State* l,int index){return index==4?l->bid:l->buyout;}
 void Push(lua_State* l,bool value){l->result=value;}
}
''' + body + r'''
int main(){
 Item item; Creature npc; Player p; p.owned=&item;p.npc=&npc;lua_State l{&npc,&item};
 auto rejected=[&](){l.result=true;assert(SubmitOwnedAuction(&l,&p)==1);assert(!l.result);assert(p.session.calls==0);};
 rejected();config.enabled=true;
 p.session.bot=false;rejected();p.session.bot=true;
 p.owned=nullptr;rejected();p.owned=&item;
 p.npc=nullptr;rejected();p.npc=&npc;
 npc.spawn=0;rejected();npc.spawn=1;
 item.slot=0;rejected();item.slot=23;
 item.proto.Class=2;rejected();item.proto.Class=7;
 item.tradable=false;rejected();item.tradable=true;
 p.quest=true;rejected();p.quest=false;
 p.combat=true;rejected();p.combat=false;
 p.alive=false;rejected();p.alive=true;
 p.map.dungeon=true;rejected();p.map.dungeon=false;
 item.count=0;rejected();item.count=1001;rejected();item.count=3;
 l.bid=0;rejected();l.bid=100;
 l.buyout=99;rejected();l.buyout=10001;rejected();l.buyout=200;
 auctionMgr.deposit=1001;rejected();auctionMgr.deposit=10;
 p.money=109;rejected();p.money=110;
 assert(SubmitOwnedAuction(&l,&p)==1&&l.result&&p.session.calls==1);
 assert((p.session.fields==std::vector<uint32>{77,1,42,3,100,200,720}));
 assert(p.money==110&&item.count==3); // adapter never edits inventory/currency itself
}
'''
with tempfile.TemporaryDirectory(prefix="aimmo-owned-auction-") as directory:
    root=Path(directory)
    (root/"test.cpp").write_text(source)
    subprocess.run(["c++","-std=c++17","-Wall","-Wextra","-Werror",str(root/"test.cpp"),"-o",str(root/"test")],check=True)
    subprocess.run([str(root/"test")],check=True)
print("Owned auction preflight and packet contract: PASS")
