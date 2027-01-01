import test from 'node:test'
import assert from 'node:assert/strict'
import {cases,arms,evaluate} from './classic-pairs.mjs'
import {createExecutiveRouter} from '../sidecar/src/living-world-v3/executive-router.ts'
import {selectLocalIntent} from '../sidecar/src/living-world-v3/drives.ts'
const suite=cases([1,2])
const pins=Object.fromEntries(arms.map(arm=>[arm,{selector:arm,build:'fixture-'+arm}]))
const rows=suite.flatMap(c=>arms.map((arm,i)=>({hash:c.hash,arm,status:200,source:'http_executive',
  fallback:false,selector:arm,servedBuild:pins[arm].build,trained:true,ms:20+i,
  intent:{reason:'fixture',...(!i?{kind:'continue'}:{
    combat:{kind:'continue'},queue:{kind:'pvp_queue',bg_type:2,bg_name:'Warsong Gulch'},
    dungeon:{kind:'instance_launch',activity:204544,dungeon_name:'Deadmines'},
    market:{kind:'market_bias',item_entry:2589,bias_pct:c.request.market_hints[0]?.bias_pct}
  }[c.goal])}})))
test('paired proxy and latency',()=>{
  const r=evaluate({pins,rows},suite)
  assert.deepEqual(r.comparison,{hitRateDelta:1,seedBootstrap95:[1,1]})
  assert.equal(r.arms['v5.6'].p95Ms,21)
})
test('refuse incomplete, duplicate or unverified pairs',()=>{
  for(const change of [{status:401},{servedBuild:'wrong'},{selector:''},{trained:false},{source:'local_v3'},{fallback:true},{fallback:undefined}])
    assert.equal(evaluate({pins,rows:[...rows.slice(0,2),{...rows[2],...change},...rows.slice(3)]},suite).comparison,null)
  const missing=evaluate({pins,rows:rows.filter(r=>r!==rows[2])},suite)
  assert.equal(missing.paired,5)
  assert.equal(missing.comparison,null)
  assert.throws(()=>evaluate({pins,rows:rows.concat(rows)},suite))
  assert.equal(evaluate({pins,rows:[{...rows[0],intent:rows[3].intent},...rows.slice(1)]},suite).combat.arms[arms[0]].invalid,1)
})
test('router wire format, silent fallback and restored route',async t=>{
  const c=suite[0].request
  const ctx={body:c.body,life:{guid:c.soul_id,arc:c.arc,drives:c.drives},marketHints:c.market_hints}
  const urls=[], bodies=[]
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    urls.push(url)
    bodies.push(opt.body)
    return urls.length===2?new Response(null,{status:503}):Response.json({intent:rows[0].intent})
  })
  const original={AI_MMO_V3_EXECUTIVE_URL:'https://api.openagi.sh/wow'}
  for(const env of [original,{AI_MMO_V3_EXECUTIVE_URL:'https://fixture.invalid'},original])
    assert.equal((await createExecutiveRouter(env).decide(ctx)).source,env===original?'http_executive':'local_v3')
  assert.deepEqual(bodies.map(body=>JSON.parse(body)),[c,c,c])
  assert.deepEqual(urls,['https://api.openagi.sh/wow/v3/decide','https://fixture.invalid/v3/decide','https://api.openagi.sh/wow/v3/decide'])
})

test('malformed actions count as invalid and stay in the paired denominator',()=>{
  const subset=suite.filter(c=>c.seed===1 && c.goal!=='queue')
  const changes={
    combat:{kind:'set_posture',solo:99,group:0,pvp:0,profession:0,social:0,econ_profile:0},
    dungeon:{is_raid:0},market:{bias_pct:.5}
  }
  const captures=subset.flatMap(c=>rows.filter(r=>r.hash===c.hash).map(r=>
    r.arm===arms[0]?r:{...r,intent:{...r.intent,...changes[c.goal]}}))
  const result=evaluate({pins,rows:captures},subset)
  assert.equal(result.paired,2)
  assert.equal(result.arms[arms[1]].invalid,2)
  assert.equal(result.combat.arms[arms[1]].invalid,1)
  assert.equal(result.arms[arms[1]].completed,0)
  assert.equal(result.arms[arms[1]].hits,0)
})

test('Deadmines requires finder activity, not map ID, and a non-raid launch',()=>{
  const dungeon=suite.find(c=>c.goal==='dungeon')
  const [listed]=dungeon.request.body.eligible_dungeons
  assert.deepEqual(listed,{activity:204544,map:36,size:5,min_lvl:17,max_lvl:26,name:'Deadmines'})
  for(const [change,hits] of [[{},1],[{is_raid:false},1],[{activity:listed.map},0],[{is_raid:null},0],[{is_raid:true},0]]){
    const captures=rows.filter(r=>r.hash===dungeon.hash).map(r=>({...r,intent:{...r.intent,...change}}))
    const result=evaluate({pins,rows:captures},[dungeon])
    assert.equal(result.paired,1)
    assert.equal(result.arms[arms[1]].hits,hits)
    assert.equal(result.arms[arms[1]].invalid,1-hits)
  }
})

test('latency percentiles and whole-seed bootstrap with unequal seed effects',()=>{
  const captures=rows.map((r,i)=>({...r,ms:10*(1+Math.floor(i/2)),
    intent:i>=8?rows[0].intent:i===0?{kind:'set_posture',reason:'fixture',solo:10,group:0,pvp:0,profession:0,social:0,econ_profile:0}:r.intent}))
  const result=evaluate({pins,rows:captures},suite)
  assert.equal(result.arms[arms[1]].p50Ms,40)
  assert.equal(result.arms[arms[1]].p95Ms,80)
  assert.deepEqual(result.comparison,{hitRateDelta:.5,seedBootstrap95:[0,1]})
})

test('each compared scenario offers its scoring action through the drive engine',()=>{
  const kinds={combat:'continue',queue:'pvp_queue',dungeon:'instance_launch',market:'market_bias'}
  for(const c of cases()){
    const {body,drives,arc,market_hints,soul_id:guid}=c.request
    const life={guid,arc,drives,econProfile:body.posture.econ_profile,bgTicks:0,lastSeenMs:0}
    const intent=selectLocalIntent(life,body,market_hints)
    assert.equal(intent.kind,kinds[c.goal])
    const row={hash:c.hash,arm:arms[1],status:200,source:'http_executive',fallback:false,
      selector:arms[1],servedBuild:pins[arms[1]].build,trained:true,ms:1,intent}
    const result=evaluate({pins,rows:[row]},[c])
    assert.equal((c.goal==='combat'?result.combat:result).arms[arms[1]].hits,1)
  }
})

test('combat served locally is excluded without suppressing the comparison',()=>{
  const combat=new Set(suite.filter(c=>c.goal==='combat').map(c=>c.hash))
  const captures=rows.map(r=>combat.has(r.hash)&&r.arm===arms[1]?{...r,source:'local_v3',fallback:true}:r)
  const result=evaluate({pins,rows:captures},suite)
  assert.equal(result.combat.arms[arms[1]].excluded,2)
  assert.equal(result.arms[arms[1]].excluded,0)
  assert.deepEqual(result.comparison,{hitRateDelta:1,seedBootstrap95:[1,1]})
})

test('market cases cover both directions and score only the hinted one',()=>{
  const market=cases().filter(c=>c.goal==='market')
  const signs=market.map(c=>Math.sign(c.request.market_hints[0].bias_pct))
  assert.deepEqual(signs,[1,-1,1,-1,1,-1,1,-1])
  for(const c of market.slice(0,2)){
    const {bias_pct:bias}=c.request.market_hints[0]
    for(const [value,completed,hits] of [[bias,1,1],[-bias,1,0],[0,1,0],[51,0,0]]){
      const row={hash:c.hash,arm:arms[1],status:200,source:'http_executive',fallback:false,selector:arms[1],
        servedBuild:pins[arms[1]].build,trained:true,ms:1,intent:{kind:'market_bias',reason:'fixture',item_entry:2589,bias_pct:value}}
      const stats=evaluate({pins,rows:[row]},[c]).arms[arms[1]]
      assert.deepEqual([stats.completed,stats.hits],[completed,hits])
    }
  }
})

test('every compared goal gives the v5.6 adapter eight distinct questions',()=>{
  for(const goal of ['queue','dungeon','market']){
    const seen=cases().filter(c=>c.goal===goal).map(({request:{body,drives,market_hints}})=>{
      const numbers={queue:body.eligible_bgs.map(b=>b.bg_type),dungeon:body.eligible_dungeons.map(d=>d.activity),
        market:market_hints.map(h=>[h.item_entry,h.bias_pct])}[goal]
      return JSON.stringify([body.level,drives,numbers])
    })
    assert.equal(new Set(seen).size,8)
  }
  const biases=cases().filter(c=>c.goal==='market').map(c=>Math.abs(c.request.market_hints[0].bias_pct))
  assert.equal(new Set(biases).size,8)
  assert(biases.every(b=>b>=6 && b<=50))
  for(const {goal,request:{body}} of cases()){
    if(goal==='dungeon') assert(body.level>=17 && body.level<=26)
    if(goal==='queue') assert(body.level>=10 && body.level<=19 && body.xp_locked===(body.level===19))
  }
})

test('combat latency, outcomes and exclusions never move the compared stats',()=>{
  const combat=new Set(suite.filter(c=>c.goal==='combat').map(c=>c.hash))
  const base=evaluate({pins,rows},suite)
  for(const change of [{ms:400},{intent:{kind:'bogus',reason:'fixture'}},{source:'local_v3',fallback:true}]){
    const result=evaluate({pins,rows:rows.map(r=>combat.has(r.hash)&&r.arm===arms[0]?{...r,...change}:r)},suite)
    assert.deepEqual([result.arms,result.paired,result.comparison],[base.arms,base.paired,base.comparison])
    assert.notDeepEqual(result.combat,base.combat)
  }
})

test('queue and dungeon score on IDs, with label mismatches counted apart',()=>{
  for(const [goal,id,label] of [['queue','bg_type','bg_name'],['dungeon','activity','dungeon_name']]){
    const c=suite.find(x=>x.goal===goal), row=rows.find(r=>r.hash===c.hash && r.arm===arms[1])
    for(const [change,hits,mismatches] of [[{},1,0],[{[label]:'Other'},1,1],[{[label]:undefined},1,1],[{[id]:999},0,0]]){
      const stats=evaluate({pins,rows:[{...row,intent:{...row.intent,...change}}]},[c]).arms[arms[1]]
      assert.deepEqual([stats.hits,stats.invalid,stats.nameMismatches],[hits,1-hits,mismatches])
    }
  }
})
