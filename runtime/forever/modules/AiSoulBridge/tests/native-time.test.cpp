// Port of runtime/native/native-time.test.cpp against AiSoulNativeTimeCore.h (Forever).
// The AiMmoSpellCompletion identity check is not part of the ledger; Forever's cast identity is checked
// in AiSoulNativeTime.cpp (Spell cast GUIDs are unique per cast). Build:
// c++ -std=c++20 -Wall -Wextra -Werror -I runtime/forever/modules/AiSoulBridge runtime/forever/modules/AiSoulBridge/tests/native-time.test.cpp -o /tmp/native-time-test
#include "AiSoulNativeTimeCore.h"
#include <cassert>
using namespace AiSoul::NativeTime;
Sample sample(uint64_t t){Sample s;s.boot="boot";s.body=1;s.generation=2;s.wall=120000+t;s.steady=10000+t;
    s.online=s.eligible=s.moving=true;s.phase=1;s.lease="lease";s.adapter="quest";s.target=9;s.expires=200000;
    s.motion=5;s.progress=t;s.x=double(t)/1000;s.distance=100-s.x;return s;}
int main(){
    auto follow=[](uint64_t t){auto s=sample(t);s.lease.clear();s.adapter="coordination";s.decision="decision";
        s.snapshot="original-scope";s.observed=119000;s.dispatched=120000;s.expires=160000;s.peerGeneration=4;return s;};
    Ledger following;following.Observe(follow(100),100);following.Observe(follow(200),100);
    auto followingEnd=follow(60000);following.Observe(followingEnd,100);
    auto followed=following.Read("boot",2);assert(followed[0].follow==100&&followed[0].productive==100);
    assert(followed[0].actions[0].lease.empty()&&followed[0].actions[0].decision=="decision"&&
        followed[0].actions[0].kind=="follow_navigation");
    for(int fault=0;fault<16;fault++){
        Ledger f;auto a=follow(100),b=follow(200);f.Observe(a,100);
        if(fault==0)b.decision="other";
        if(fault==1)b.snapshot="other";
        if(fault==2)b.peerGeneration++;
        if(fault==3)b.observed++;
        if(fault==4)b.dispatched++;
        if(fault==5)b.lease="synthetic";
        if(fault==6)b.motion++;
        if(fault==7)b.distance=a.distance;
        if(fault==8)b.progress=a.progress;
        if(fault==9)b.x=100;
        if(fault==10)b.dx=1;
        if(fault==11)b.expires=b.wall;
        if(fault==12)b.melee=true;
        if(fault==13)b.casting=true;
        if(fault==14)b.eligible=false;
        if(fault==15)b.steady+=2000;
        f.Observe(b,100);b.wall=180000;b.steady+=60000;f.Observe(b,100);
        auto rows=f.Read("boot",2);assert(rows[0].follow==0&&rows[0].productive==0);
    }
    auto harvest=[](uint64_t t){auto s=sample(t);s.adapter="gather";s.moving=false;s.casting=true;
        s.cast=42;s.spell=2366;s.remaining=5000-t;s.x=0;s.distance=0;return s;};
    Ledger cast;cast.Observe(harvest(100),100);cast.Observe(harvest(200),100);
    auto end=harvest(200);end.wall=180000;end.steady+=60000;cast.Observe(end,100);
    auto observed=cast.Read("boot",2);assert(observed.size()==1&&observed[0].casting==100&&observed[0].productive==0);
    assert(observed[0].actions.size()==1&&observed[0].actions[0].kind=="gather_cast");
    auto duelCast=[&](uint64_t t){auto s=harvest(t);s.adapter="duel";s.pair="pair";s.peerLease="peer-lease";
        s.peerGeneration=3;return s;};
    Ledger duel;duel.Observe(duelCast(100),100);duel.Observe(duelCast(200),100);
    auto duelEnd=duelCast(200);duelEnd.wall=180000;duelEnd.steady+=60000;duel.Observe(duelEnd,100);
    auto duelRows=duel.Read("boot",2);assert(duelRows[0].casting==100&&duelRows[0].duelCasting==100&&duelRows[0].productive==0);
    assert(duelRows[0].actions[0].kind=="duel_cast"&&duelRows[0].actions[0].peerLease=="peer-lease");
    for(int fault=0;fault<9;fault++){
        Ledger d;auto a=duelCast(100),b=duelCast(200);d.Observe(a,100);
        if(fault==0)b.pair="different";
        if(fault==1)b.peerLease="different";
        if(fault==2)b.peerGeneration++;
        if(fault==3)b.peerLease=b.lease;
        if(fault==4)b.pair.clear();
        if(fault==5)b.peerGeneration=0;
        if(fault==6)b.cast++;
        if(fault==7)b.remaining=a.remaining;
        if(fault==8){b.casting=false;b.moving=true;}
        d.Observe(b,100);b.wall=180000;b.steady+=60000;d.Observe(b,100);
        auto rows=d.Read("boot",2);assert(rows[0].casting==0&&rows[0].duelCasting==0&&rows[0].productive==0);
    }
    Ledger mixed;auto walk1=sample(100),walk2=sample(200);walk1.adapter=walk2.adapter="gather";
    mixed.Observe(walk1,100);mixed.Observe(walk2,100);
    auto castStart=harvest(300),castNext=harvest(400);castStart.x=castNext.x=walk2.x;
    mixed.Observe(castStart,100);mixed.Observe(castNext,100);auto finish=castNext;
    finish.wall=180000;finish.steady+=60000;mixed.Observe(finish,100);
    auto both=mixed.Read("boot",2);assert(both[0].actions.size()==2);
    assert(both[0].productive==100&&both[0].casting==100&&both[0].eligible==300);
    for(int fault=0;fault<15;fault++){
        Ledger c;auto p=harvest(100),q=harvest(200);c.Observe(p,100);
        if(fault==0)q.cast++;
        if(fault==1)q.spell++;
        if(fault==2)q.remaining=p.remaining;
        if(fault==3)q.remaining=p.remaining+100;
        if(fault==4)q.remaining=0;
        if(fault==5)q.remaining-=2000;
        if(fault==6)q.casting=false;
        if(fault==7)q.moving=true;
        if(fault==8)q.x=1;
        if(fault==9)q.target++;
        if(fault==10)q.lease="different";
        if(fault==11)q.expires=q.wall;
        if(fault==12)q.adapter="quest";
        if(fault==13)q.eligible=false;
        if(fault==14)q.map++;
        c.Observe(q,100);auto finish=q;finish.wall=180000;finish.steady+=60000;c.Observe(finish,100);
        auto rows=c.Read(q.boot,q.generation);assert(rows.size()==1&&rows[0].casting==0&&rows[0].productive==0);
    }
    Ledger l;l.Observe(sample(100),100);l.Observe(sample(200),100);l.Observe(sample(60000),100);
    auto a=l.Read("boot",2);assert(a.size()==1&&a[0].online==100&&a[0].eligible==100&&a[0].productive==100);
    assert(a[0].actions[0].milliseconds==100&&a[0].actions[0].from==120100&&a[0].actions[0].to==120200);
    assert(l.Read("other",2).empty()&&l.Read("boot",3).empty());
    for(int fault=0;fault<16;fault++){
        Ledger x;auto p=sample(100),q=sample(200);x.Observe(p,100);
        if(fault==0)q.lease="new";
        if(fault==1)q.generation++;
        if(fault==2)q.boot="new";
        if(fault==3)q.expires=q.wall;
        if(fault==4)q.motion++;
        if(fault==5)q.progress=p.progress;
        if(fault==6)q.distance=p.distance;
        if(fault==7)q.x=1000;
        if(fault==8)q.moving=false;
        if(fault==9)q.eligible=false;
        if(fault==10)q.online=false;
        if(fault==11)q.map++;
        if(fault==12)q.phase++;
        if(fault==13)q.steady+=5000;
        if(fault==14)q.target++;
        if(fault==15)q.x=std::nan("");
        x.Observe(q,100);auto end=q;end.wall=180000;end.steady+=60000;x.Observe(end,100);
        auto r=x.Read(q.boot,q.generation);assert(r.size()==1&&r[0].productive==0);
    }
    Ledger gap;gap.Observe(sample(100),100);gap.Observe(sample(2100),2000);gap.Observe(sample(60000),100);
    assert(gap.Read("boot",2)[0].online==0);
    // Duplicate observation and read replay are not new duration.
    Ledger replay;replay.Observe(sample(100),100);replay.Observe(sample(200),100);replay.Observe(sample(200),100);
    replay.Observe(sample(60000),100);assert(replay.Read("boot",2)[0].productive==100);
    assert(replay.Read("boot",2)[0].productive==100);
    auto combat=[](uint64_t t){auto s=sample(t);s.moving=false;s.melee=true;s.enemy=12345;s.x=0;return s;};
    auto impact=[](Ledger& ledger,Sample const& s,uint64_t t){
        auto token=ledger.MeleeScope(s.body,s.generation,s.enemy,s.wall+t);assert(token);
        assert(ledger.RecordMeleeImpact(*token,s.wall+t,s.steady+t,5));
    };
    auto flush=[](Ledger& ledger,Sample s){s.wall=180000;s.steady+=60000;ledger.Observe(s,100);return ledger.Read(s.boot,s.generation);};
    Ledger melee;melee.Observe(combat(100),100);impact(melee,combat(100),50);melee.Observe(combat(200),100);
    for(uint64_t t=300;t<=600;t+=100)melee.Observe(combat(t),100);
    impact(melee,combat(600),50);melee.Observe(combat(700),100);
    auto strikes=flush(melee,combat(700));
    assert(strikes[0].melee==450&&strikes[0].productive==0&&strikes[0].casting==0);
    assert(strikes[0].actions[0].kind=="quest_melee"&&strikes[0].actions[0].from==120200&&strikes[0].actions[0].to==120650);
    assert(strikes[0].actions[0].enemy==12345);
    for(int fault=0;fault<16;fault++){
        Ledger m;auto a= combat(100),b=combat(200),c=combat(300);m.Observe(a,100);
        if(fault!=0)impact(m,a,50);
        m.Observe(b,100);
        if(fault==1)c.lease="other";
        if(fault==2)c.target++;
        if(fault==3)c.enemy++;
        if(fault==4)c.moving=true;
        if(fault==5)c.casting=true;
        if(fault==6)c.melee=false;
        if(fault==7)c.eligible=false;
        if(fault==8)c.online=false;
        if(fault==9)c.expires=c.wall;
        if(fault==10)c.map++;
        if(fault==11)c.phase++;
        if(fault==12)c.x=1;
        if(fault==13)c.steady+=5000;
        if(fault!=14){
            auto token=m.MeleeScope(b.body,b.generation,b.enemy,b.wall+50);assert(token);
            if(fault==15)token->lease="stale";
            bool recorded=m.RecordMeleeImpact(*token,b.wall+50,b.steady+50,5);
            assert(recorded==(fault!=15));
        }
        m.Observe(c,100);auto rows=flush(m,c);assert(rows[0].melee==0);
    }
    Ledger idle;idle.Observe(combat(100),100);impact(idle,combat(100),50);idle.Observe(combat(200),100);
    for(uint64_t t=300;t<=6200;t+=100)idle.Observe(combat(t),100);
    impact(idle,combat(6200),50);idle.Observe(combat(6300),100);
    assert(flush(idle,combat(6300))[0].melee==0); // Long cooldown cannot invent productive time.
    Ledger missed;missed.Observe(combat(100),100);auto missing=missed.MeleeScope(1,2,12345,120150);assert(missing);
    assert(!missed.RecordMeleeImpact(*missing,120150,10150,0));
    assert(!missed.MeleeScope(1,2,12345,121101));assert(!missed.MeleeScope(1,3,12345,120150));
    auto questCast=[&](uint64_t t){auto s=harvest(t);s.adapter="quest";s.enemy=12345;return s;};
    Ledger quest;quest.Observe(questCast(100),100);quest.Observe(questCast(200),100);
    auto questRows=flush(quest,questCast(200));
    assert(questRows[0].casting==100&&questRows[0].questCasting==100&&questRows[0].actions[0].kind=="quest_cast");
    auto paired=[&](uint64_t t){auto s=combat(t);s.adapter="duel";s.pair="pair";s.peerLease="peer-lease";s.peerGeneration=3;return s;};
    Ledger dm;dm.Observe(paired(100),100);impact(dm,paired(100),50);dm.Observe(paired(200),100);
    impact(dm,paired(200),50);dm.Observe(paired(300),100);
    auto duelMelee=flush(dm,paired(300));assert(duelMelee[0].melee==50&&duelMelee[0].duelMelee==50);
}
