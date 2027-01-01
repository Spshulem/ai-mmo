// Offline only. A trusted capture adapter must independently verify served build metadata.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

export const arms = ['wow-classic-v3.5','v5.6']
export const digest = request => createHash('sha256').update(JSON.stringify(request)).digest('hex')
export function cases(seeds = [9053,11579,17713,22447,32003,40231,53173,61547]) {
  return seeds.flatMap((seed,n) => ['combat','queue','dungeon','market'].map((goal,i) => {
    const guid = seed*10+i
    // Level, drives and bias are all the v5.6 adapter sees, so they must differ between seeds.
    const k = n%8, level = [20+k,12+k,17+k,11+2*k][i]
    const names = ['progression','wealth','pvp','pve_group','social_guild','chill_explore']
    const main = ['progression','pvp','pve_group','wealth'][i], share = .45+.02*k+seed%10/1000
    const weights = names.map((name,j)=>name===main?0:2+(seed>>>j&1)), total = weights.reduce((a,b)=>a+b)
    const drives = Object.fromEntries(names.map((name,j)=>[name,+(name===main?share:(1-share)*weights[j]/total).toFixed(4)]))
    const body = {guid,name:'Eval'+guid,level,xp:0,xp_next:Math.round(8*level*(45+5*level)/100)*100,xp_locked:i===1&&level===19,
      class_id:1,race_id:1,gold_copper:seed,bag_free:seed%12,map:0,zone:40,area:40,
      x:-10500+seed%100,y:1100,z:40,alive:true,in_combat:i===0,hp_pct:i===0?10+seed%20:100,
      in_bg:false,in_bg_queue:false,in_dungeon:false,in_raid:false,in_town:i===3,
      // Posture already matches drives, so the drive engine proposes the goal action, not a realignment.
      posture:{solo:drives.progression,group:drives.pve_group,pvp:drives.pvp,profession:drives.wealth,
        social:drives.social_guild+drives.chill_explore,econ_profile:drives.wealth>=.26?2:drives.wealth<=.12?0:1},
      grouped:false,group_size:1,group_leader:0,guild_id:0,guild_name:'',
      professions:[],nearby_players:[],eligible_bgs:i===1?[{bg_type:2,name:'Warsong Gulch'}]:[],
      eligible_dungeons:i===2?[{activity:204544,map:36,size:5,min_lvl:17,max_lvl:26,name:'Deadmines'}]:[]}
    const request = {soul_id:guid,body,drives,arc:['leveler','twink_pvp','dungeon_runner','ah_goblin'][i],
      market_hints:i===3?[{item_entry:2589,bias_pct:(n%2?-1:1)*(6+3*k+seed%3),listings:seed%50+1,min_unit:10}]:[]}
    return {seed,goal,request,hash:digest(request)}
  }))
}

function score({request:r,goal},a) {
  if (!a || typeof a.reason!=='string' || !a.reason.trim()) return 'invalid'
  switch(a.kind) {
    case 'continue': return goal==='combat'?'hit':'miss'
    case 'set_posture':
      return ['solo','group','pvp','profession','social'].every(k=>Number.isFinite(a[k]) && a[k]>=0 && a[k]<=10)
        && [0,1,2].includes(a.econ_profile) && (a.xp_lock===undefined || typeof a.xp_lock==='boolean')?'miss':'invalid'
    case 'pvp_queue': return r.body.eligible_bgs.some(b=>b.bg_type===a.bg_type)?'hit':'invalid'
    case 'instance_launch': return r.body.eligible_dungeons.some(d=>d.activity===a.activity && (a.is_raid===undefined || a.is_raid===false))?'hit':'invalid'
    case 'market_bias': {
      const hint=r.market_hints.find(h=>h.item_entry===a.item_entry)
      if(!hint || !Number.isInteger(a.bias_pct) || Math.abs(a.bias_pct)>50) return 'invalid'
      return Math.sign(a.bias_pct)===Math.sign(hint.bias_pct)?'hit':'miss'
    }
    default: return 'invalid'
  }
}

// The game acts on IDs only, so a wrong or missing label is counted but never changes the score.
function mislabeled({request:{body}},a) {
  if(a.kind==='pvp_queue') return body.eligible_bgs.find(b=>b.bg_type===a.bg_type)?.name!==a.bg_name
  return a.kind==='instance_launch' && body.eligible_dungeons.find(d=>d.activity===a.activity)?.name!==a.dungeon_name
}

export function evaluate({pins,rows}, suite=cases()) {
  const byKey = new Map()
  for(const arm of arms) for(const k of ['selector','build'])
    assert(typeof pins[arm][k]==='string' && pins[arm][k].trim())
  assert.notEqual(pins[arms[0]].build,pins[arms[1]].build)
  for(const row of rows) {
    const key=row.hash+row.arm
    assert(arms.includes(row.arm) && suite.some(c=>c.hash===row.hash) && !byKey.has(key))
    byKey.set(key,row)
  }
  const blank=()=>arms.map(()=>({excluded:0,invalid:0,completed:0,hits:0,nameMismatches:0,times:[]}))
  const stats=blank(), combatStats=blank()
  const clusters=new Map()
  // The opt-in v5.6 adapter never consults the model in combat, so combat is reported but not compared.
  const comparable=suite.filter(c=>c.goal!=='combat').length
  let paired=0
  for(const c of suite) {
    const scores=arms.map((arm,i)=>{
      const row=byKey.get(c.hash+arm), s=(c.goal==='combat'?combatStats:stats)[i]
      if(!row || row.status!==200 || row.source!=='http_executive' || row.fallback!==false ||
        row.selector!==pins[arm].selector || row.servedBuild!==pins[arm].build || row.trained!==true ||
        !Number.isFinite(row.ms) || row.ms<0) {
        s.excluded++
        return null
      }
      s.times.push(row.ms)
      const outcome=score(c,row.intent)
      if(outcome==='invalid') s.invalid++
      else {
        s.completed++
        if(mislabeled(c,row.intent)) s.nameMismatches++
      }
      if(outcome==='hit') s.hits++
      return Number(outcome==='hit')
    })
    if(c.goal==='combat' || scores.includes(null)) continue
    paired++
    clusters.set(c.seed,(clusters.get(c.seed)??0)+scores[1]-scores[0])
  }
  const summarize=block=>Object.fromEntries(block.map(({times,...s},i)=>{
    times.sort((a,b)=>a-b)
    const q=p=>times[Math.ceil(times.length*p)-1]??null
    return [arms[i],{...s,p50Ms:q(.5),p95Ms:q(.95)}]
  }))
  const result={attemptsPerArm:comparable,paired,arms:summarize(stats),
    combat:{attemptsPerArm:suite.length-comparable,arms:summarize(combatStats)},comparison:null}
  if(paired===comparable && clusters.size>=2) {
    const sums=[...clusters.values()]
    const delta=sums.reduce((a,b)=>a+b,0)/paired
    let state=773
    const samples=Array.from({length:5000},()=>sums.reduce(total=>{
      state=(Math.imul(state,1664525)+1013904223)>>>0
      return total+sums[Math.floor(state/2**32*sums.length)]
    },0)/paired).sort((a,b)=>a-b)
    result.comparison={hitRateDelta:delta,seedBootstrap95:[samples[125],samples[4874]]}
  }
  return result
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(process.argv[2]?evaluate(JSON.parse(readFileSync(process.argv[2],'utf8'))):cases(),null,2))
