#include "../runtime/native/AiMmoDungeonFormation.h"
#include <cassert>
#include <array>

struct Map { bool dungeon=true; bool IsDungeon() { return dungeon; } };
struct Player {
    Map* map; bool bot=true, tank=false, alive=true, world=true, bg=false; unsigned phase=1;
    Map* GetMap() { return map; }
    bool IsInWorld() { return world; }
    bool IsAlive() { return alive; }
    bool InBattleground() { return bg; }
    unsigned GetPhaseMask() { return phase; }
};
struct Ref {
    Player* source; Ref* following=nullptr;
    Player* GetSource() { return source; }
    Ref* next() { return following; }
};
struct Group {
    Ref* first; unsigned count=5; bool lfg=true, raid=false, bg=false, bf=false;
    Ref* GetFirstMember() { return first; }
    unsigned GetMembersCount() { return count; }
    bool isLFGGroup() { return lfg; }
    bool isRaidGroup() { return raid; }
    bool isBGGroup() { return bg; }
    bool isBFGroup() { return bf; }
};
int main() {
    Map instance, otherInstance;
    std::array<Player,5> players{{{&instance},{&instance},{&instance},{&instance},{&instance}}};
    players[2].tank=true;
    std::array<Ref,5> refs{{{&players[0]},{&players[1]},{&players[2]},{&players[3]},{&players[4]}}};
    for(unsigned i=0;i<4;++i) refs[i].following=&refs[i+1];
    Group group{&refs[0]};
    auto choose=[&](Player* p, bool enabled=true) {
        return AiMmoDungeonFormation::TankAnchor(&group,p,enabled,
            [](Player* member){return member->bot;},[](Player* member){return member->tank;});
    };
    for(auto& p:players) assert(choose(&p)==&players[2]);
    assert(!choose(&players[0],false));
    for(auto& p:players) {
        p.bot=false; assert(!choose(&players[0])); p.bot=true;
        p.world=false; assert(!choose(&players[0])); p.world=true;
        p.map=&otherInstance; assert(!choose(&players[0])); p.map=&instance;
        p.phase=2; assert(!choose(&players[0])); p.phase=1;
        p.bg=true; assert(!choose(&players[0])); p.bg=false;
    }
    players[2].alive=false; assert(!choose(&players[0])); players[2].alive=true;
    players[1].tank=true; assert(!choose(&players[0])); players[1].tank=false;
    players[2].tank=false; assert(!choose(&players[0])); players[2].tank=true;
    for(bool* flag:{&group.raid,&group.bg,&group.bf}) {
        *flag=true;assert(!choose(&players[0]));*flag=false;
    }
    group.lfg=false;assert(!choose(&players[0]));group.lfg=true;
    group.count=4;assert(!choose(&players[0]));group.count=5;
    refs[4].source=nullptr;assert(!choose(&players[0]));refs[4].source=&players[4];
    refs[3].following=nullptr;assert(!choose(&players[0]));refs[3].following=&refs[4];
    Player stranger{&instance};assert(!choose(&stranger));
    instance.dungeon=false;assert(!choose(&players[0]));
}
