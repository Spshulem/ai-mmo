#include "AiMmoNativeTime.h"
#include "AiMmoSpellCompletion.h"
#include <cassert>
using namespace AiMmoNativeTime;
Sample sample(uint64_t t){Sample s;s.boot="boot";s.body=1;s.generation=2;s.wall=120000+t;s.steady=10000+t;
    s.online=s.eligible=s.moving=true;s.phase=1;s.lease="lease";s.adapter="quest";s.target=9;s.expires=200000;
    s.motion=5;s.progress=t;s.x=double(t)/1000;s.distance=100-s.x;return s;}
int main(){
    AiMmoSpellCompletion cast1,cast2;
    assert(cast1.Identity()!=0&&cast1.Identity()!=cast2.Identity());
    auto harvest=[](uint64_t t){auto s=sample(t);s.adapter="gather";s.moving=false;s.casting=true;
        s.cast=42;s.spell=2366;s.remaining=5000-t;s.x=0;s.distance=0;return s;};
    Ledger cast;cast.Observe(harvest(100),100);cast.Observe(harvest(200),100);
    auto end=harvest(200);end.wall=180000;end.steady+=60000;cast.Observe(end,100);
    auto observed=cast.Read("boot",2);assert(observed.size()==1&&observed[0].casting==100&&observed[0].productive==0);
    assert(observed[0].actions.size()==1&&observed[0].actions[0].kind=="gather_cast");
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
}
