import test from 'node:test'
import assert from 'node:assert/strict'
import {cases,arms,evaluate} from './classic-pairs.mjs'
import {createExecutiveRouter} from '../sidecar/src/living-world-v3/executive-router.ts'
const suite=cases([1,2])
const pins=Object.fromEntries(arms.map(arm=>[arm,{selector:arm,build:'fixture-'+arm}]))
const rows=suite.flatMap(c=>arms.map((arm,i)=>({hash:c.hash,arm,status:200,source:'http_executive',
  fallback:false,selector:arm,servedBuild:pins[arm].build,trained:true,ms:20+i,
  intent:{reason:'fixture',...(!i?{kind:'continue'}:{
    combat:{kind:'continue'},queue:{kind:'pvp_queue',bg_type:2,bg_name:'Warsong Gulch'},
    dungeon:{kind:'instance_launch',activity:36,dungeon_name:'Deadmines'},
    market:{kind:'market_bias',item_entry:2589,bias_pct:1}
  }[c.goal])}})))
test('paired proxy and latency',()=>{
  const r=evaluate({pins,rows},suite)
  assert.deepEqual(r.comparison,{hitRateDelta:.75,seedBootstrap95:[.75,.75]})
  assert.equal(r.arms['v5.6'].p95Ms,21)
})
test('refuse incomplete, duplicate or unverified pairs',()=>{
  for(const change of [{status:401},{servedBuild:'wrong'},{selector:''},{trained:false},{source:'local_v3'},{fallback:true},{fallback:undefined}])
    assert.equal(evaluate({pins,rows:[{...rows[0],...change},...rows.slice(1)]},suite).comparison,null)
  assert.equal(evaluate({pins,rows:rows.slice(1)},suite).paired,7)
  assert.throws(()=>evaluate({pins,rows:rows.concat(rows)},suite))
  assert.equal(evaluate({pins,rows:[{...rows[0],intent:rows[3].intent},...rows.slice(1)]},suite).arms[arms[0]].invalid,1)
})
test('router wire format, silent fallback and restored route',async t=>{
  const c=suite[0].request
  const ctx={body:c.body,life:{guid:c.soul_id,arc:c.arc,drives:c.drives},marketHints:c.market_hints}
  const urls=[]
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    urls.push(url)
    assert.deepEqual(JSON.parse(opt.body),c)
    return urls.length===2?new Response(null,{status:503}):Response.json({intent:rows[0].intent})
  })
  const original={AI_MMO_V3_EXECUTIVE_URL:'https://api.openagi.sh/wow'}
  for(const env of [original,{AI_MMO_V3_EXECUTIVE_URL:'https://fixture.invalid'},original])
    assert.equal((await createExecutiveRouter(env).decide(ctx)).source,env===original?'http_executive':'local_v3')
  assert.deepEqual(urls,['https://api.openagi.sh/wow/v3/decide','https://fixture.invalid/v3/decide','https://api.openagi.sh/wow/v3/decide'])
})
