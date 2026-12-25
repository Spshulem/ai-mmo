import {z} from 'zod';
import {createHash} from 'node:crypto';
import type {Pool,RowDataPacket} from 'mysql2/promise';
import {jevConfig, fixedCohortSize} from '../jev.ts';
import type {DuelExecutionBinding} from './continuous-duel-receipt.ts';
import {NativeFollowTimeActionSchema,NATIVE_FOLLOW_TIME_SQL,validateNativeFollowTime} from './native-follow-time.ts';
import {readCurrentNativeBody} from './current-native-body.ts';
const clock=z.number().int().nonnegative().safe(),duration=clock.max(60000);
const action=z.object({lease_id:z.string().uuid(),adapter:z.enum(['quest','gather']),target_id:clock.refine(n=>n>0),
  expires_at_ms:clock,from_ms:clock,to_ms:clock,milliseconds:duration.refine(n=>n>0)}).strict();
const fields={boot_id:z.string().uuid(),
  soul_id:clock.refine(n=>n>0),character_guid:clock.refine(n=>n>0),native_generation:clock.refine(n=>n>0),
  actor_generation:clock,start_ms:clock,end_ms:clock,online_ms:duration,eligible_ms:duration,
  productive_navigation_ms:duration,discarded_samples:clock};
const actions=<T extends z.ZodTypeAny>(item:T)=>z.preprocess(
  v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===0?[]:v,z.array(item).max(16));
const kind=(a:{adapter:string;kind?:string})=>a.kind??'navigation';
const meleeKind=(a:{adapter:string;kind?:string})=>kind(a)==='quest_melee'||kind(a)==='duel_melee';
const navigationKind=(a:{adapter:string;kind?:string})=>kind(a)==='navigation'||kind(a)==='follow_navigation';
const nativeGuid=z.string().refine(v=>/^[1-9][0-9]{0,19}$/.test(v)&&BigInt(v)<=18446744073709551615n);
const duelAction=action.extend({kind:z.literal('duel_cast'),adapter:z.literal('duel'),pair_id:z.string().uuid(),
  peer_lease_id:z.string().uuid(),peer_native_generation:clock.refine(n=>n>0)}).strict();
const v3action=z.discriminatedUnion('kind',[
  action.extend({kind:z.literal('navigation')}).strict(),
  action.extend({kind:z.literal('gather_cast'),adapter:z.literal('gather')}).strict(),duelAction
]);
const v4action=z.discriminatedUnion('kind',[
  ...v3action.options,
  action.extend({kind:z.literal('quest_cast'),adapter:z.literal('quest'),execution_target_guid:nativeGuid}).strict(),
  action.extend({kind:z.literal('quest_melee'),adapter:z.literal('quest'),execution_target_guid:nativeGuid}).strict(),
  duelAction.extend({kind:z.literal('duel_melee'),execution_target_guid:nativeGuid}).strict()
]);
export const NativeTimeSchema=z.discriminatedUnion('format',[
  z.object({format:z.literal('native-update-intervals-v1'),...fields,actions:actions(action)}).strict(),
  z.object({format:z.literal('native-update-intervals-v2'),...fields,productive_casting_ms:duration,
    actions:actions(action.extend({kind:z.enum(['navigation','gather_cast'])}).strict())}).strict(),
  z.object({format:z.literal('native-update-intervals-v3'),...fields,productive_casting_ms:duration,
    productive_duel_casting_ms:duration,actions:actions(v3action)}).strict(),
  z.object({format:z.literal('native-update-intervals-v4'),...fields,productive_casting_ms:duration,
    productive_duel_casting_ms:duration,productive_quest_casting_ms:duration,productive_melee_ms:duration,
    productive_duel_melee_ms:duration,actions:actions(v4action)}).strict(),
  z.object({format:z.literal('native-update-intervals-v5'),...fields,productive_casting_ms:duration,
    productive_duel_casting_ms:duration,productive_quest_casting_ms:duration,productive_melee_ms:duration,
    productive_duel_melee_ms:duration,productive_follow_navigation_ms:duration,
    actions:actions(z.discriminatedUnion('kind',[...v4action.options,NativeFollowTimeActionSchema]))}).strict()
]).superRefine((r,c)=>{
  const casting=r.format!=='native-update-intervals-v1'?r.productive_casting_ms:0;
  const duel='productive_duel_casting_ms' in r?r.productive_duel_casting_ms:0;
  const melee='productive_melee_ms' in r?r.productive_melee_ms:0;
  const duelMelee='productive_duel_melee_ms' in r?r.productive_duel_melee_ms:0;
  const questCast='productive_quest_casting_ms' in r?r.productive_quest_casting_ms:0;
  const follow='productive_follow_navigation_ms' in r?r.productive_follow_navigation_ms:0;
  if(r.start_ms%60000||r.end_ms!==r.start_ms+60000||r.eligible_ms>r.online_ms||r.productive_navigation_ms+casting+melee>r.eligible_ms||
    r.actions.filter(navigationKind).reduce((n,a)=>n+a.milliseconds,0)!==r.productive_navigation_ms||
    r.actions.filter(a=>kind(a)==='follow_navigation').reduce((n,a)=>n+a.milliseconds,0)!==follow||
    r.actions.filter(a=>!navigationKind(a)&&!meleeKind(a)).reduce((n,a)=>n+a.milliseconds,0)!==casting||
    r.actions.filter(a=>kind(a)==='duel_cast').reduce((n,a)=>n+a.milliseconds,0)!==duel||
    r.actions.filter(a=>kind(a)==='quest_cast').reduce((n,a)=>n+a.milliseconds,0)!==questCast||
    r.actions.filter(meleeKind).reduce((n,a)=>n+a.milliseconds,0)!==melee||
    r.actions.filter(a=>kind(a)==='duel_melee').reduce((n,a)=>n+a.milliseconds,0)!==duelMelee||
    r.actions.some(a=>'peer_lease_id' in a&&a.peer_lease_id===a.lease_id)||
    r.actions.some(a=>kind(a)==='gather_cast'&&a.adapter!=='gather')||
    new Set(r.actions.map(a=>`${'decision_id' in a?'authority:'+a.decision_id:a.lease_id}:${kind(a)}:${'execution_target_guid' in a?a.execution_target_guid:''}`)).size!==r.actions.length||
    r.actions.some(a=>a.from_ms<r.start_ms||a.to_ms>r.end_ms||a.to_ms<=a.from_ms||a.to_ms>=a.expires_at_ms||
      a.milliseconds>a.to_ms-a.from_ms))c.addIssue({code:'custom',message:'invalid_native_time_interval'});
});
export type NativeTime=z.infer<typeof NativeTimeSchema>;
export class NativeTimeConflict extends Error{}
const decode=(v:any)=>typeof v==='string'?JSON.parse(v):v;
/** Pair claims and dispatch markers are immutable products of BOTH consents.
 * Validate them again for timing; one unilateral lease is never enough. */
export function validateNativeDuelTime(r:NativeTime,a:Omit<z.infer<typeof duelAction>,'kind'>&{execution_target_guid?:string},rows:Record<string,any>[]){
  if(rows.length!==2)throw new NativeTimeConflict('native_time_duel_pair');
  const own=rows.find(x=>x.lease_id===a.lease_id),peer=rows.find(x=>x.lease_id===a.peer_lease_id);
  const pair=decode(decode(own?.claim_detail)?.pair_json),other=decode(decode(peer?.claim_detail)?.pair_json);
  const bindings=pair?.bindings as DuelExecutionBinding[]|undefined;
  const b=bindings?.find(x=>x.leaseId===a.lease_id),p=bindings?.find(x=>x.leaseId===a.peer_lease_id);
  if(!own||!peer||!b||!p||bindings?.length!==2||JSON.stringify(pair)!==JSON.stringify(other)||
    pair.pair_id!==a.pair_id||b.pairId!==a.pair_id||p.pairId!==a.pair_id||b.peerLeaseId!==p.leaseId||p.peerLeaseId!==b.leaseId||
    b.soulId===p.soulId||b.soulId!==p.peerSoulId||p.soulId!==b.peerSoulId||
    b.characterGuid!==p.peerCharacterGuid||p.characterGuid!==b.peerCharacterGuid||b.characterGuid===p.characterGuid||
    b.nativeGeneration!==p.peerNativeGeneration||p.nativeGeneration!==b.peerNativeGeneration||
    b.nativeGeneration!==r.native_generation||p.nativeGeneration!==a.peer_native_generation||
    b.actorGeneration!==p.peerActorGeneration||p.actorGeneration!==b.peerActorGeneration||
    b.mapId!==p.mapId||b.actorPhaseMask!==p.peerPhaseMask||p.actorPhaseMask!==b.peerPhaseMask||
    !(b.actorPhaseMask&p.actorPhaseMask)||b.expiresAtMs!==p.expiresAtMs)
    throw new NativeTimeConflict('native_time_duel_pair');
  for(const [binding,row] of [[b,own],[p,peer]] as const){
    const authorized=Number(row.authorized_ms);
    if(!['acknowledged','failed','completed','expired'].includes(row.state)||row.consent_state!=='committed'||
      row.decision_soul_id!==row.soul_id||row.activity_id!==binding.activityId||Number(row.activity_version)!==binding.activityVersion||
      decode(row.dispatch_detail)?.pair_id!==a.pair_id||!Number.isSafeInteger(authorized)||authorized<binding.issuedAtMs||
      authorized>a.from_ms||binding.bootId!==r.boot_id||binding.issuedAtMs!==Number(row.issued_ms))
      throw new NativeTimeConflict('native_time_duel_dispatch');
    validateNativeTimeLease({...r,soul_id:binding.soulId,character_guid:binding.characterGuid,actor_generation:binding.actorGeneration},
      {...a,lease_id:binding.leaseId,target_id:binding.peerCharacterGuid,expires_at_ms:binding.expiresAtMs},row);
  }
  if(b.soulId!==r.soul_id||b.characterGuid!==r.character_guid||b.actorGeneration!==r.actor_generation||
    b.peerCharacterGuid!==a.target_id||b.expiresAtMs!==a.expires_at_ms||
    (a.execution_target_guid!==undefined&&a.execution_target_guid!==String(b.peerCharacterGuid)))
    throw new NativeTimeConflict('native_time_duel_owner');
}
export const NATIVE_DUEL_TIME_SQL=`SELECT l.*,UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
 UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,d.state consent_state,d.soul_id decision_soul_id,
 claim.detail_json claim_detail,dispatch.detail_json dispatch_detail,UNIX_TIMESTAMP(dispatch.occurred_at)*1000 authorized_ms
 FROM soul_activity_execution_lease l JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id
 JOIN soul_activity_event claim ON claim.correlation_id=l.lease_id AND claim.soul_id=l.soul_id
 AND claim.event_type='duel.pair.claimed' AND claim.source='coordination'
 JOIN soul_activity_event dispatch ON dispatch.correlation_id=l.lease_id AND dispatch.soul_id=l.soul_id
 AND dispatch.event_type='duel.pair.dispatch_authorized' AND dispatch.source='coordination'
 WHERE l.lease_id IN (?,?) LIMIT 3`;
export function nativeTimeId(r:NativeTime){
  // Body + boot + UTC minute is unique even if a remapped actor retries it.
  // A different generation/payload must conflict, not add overlapping time.
  const h=createHash('sha256').update(`${r.boot_id}:${r.character_guid}:${r.start_ms}`).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-4${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
export function validateNativeTimeLease(r:NativeTime,
  a:{lease_id:string;adapter:string;target_id:number;expires_at_ms:number;from_ms:number},l:Record<string,any>){
  if(l.lease_id!==a.lease_id||l.boot_id!==r.boot_id||Number(l.soul_id)!==r.soul_id||
    Number(l.character_guid)!==r.character_guid||Number(l.actor_generation)!==r.actor_generation||l.adapter!==a.adapter||
    Number(l.target_id)!==a.target_id||Number(l.expiry_ms)!==a.expires_at_ms||Number(l.issued_ms)>a.from_ms||
    !Number.isSafeInteger(Number(l.issued_ms))||!Number.isSafeInteger(Number(l.expiry_ms)))throw new NativeTimeConflict('native_time_lease_binding');
}
/** Telemetry only: no plan, event inbox, model call or gameplay mutation. */
export async function ingestNativeTime(db:Pool,raw:unknown,config=jevConfig(),now=Date.now(),currentBody=readCurrentNativeBody){
  const r=NativeTimeSchema.parse(raw);
  if(config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||new Set(config.cohort).size!==fixedCohortSize()||
    !config.cohort.includes(r.soul_id)||r.end_ms>now||now-r.end_ms>16*60000)
    throw new NativeTimeConflict('native_time_cohort_or_window');
  const id=nativeTimeId(r),detail=JSON.stringify(r),conn=await db.getConnection();
  try{
    await conn.beginTransaction();
    const [body]=await conn.query<RowDataPacket[]>(`SELECT p.soul_id FROM soul_playerbot p
      JOIN soul_native_runtime n ON n.singleton=1 AND n.boot_id=? WHERE p.soul_id=? AND p.character_guid=?`,
      [r.boot_id,r.soul_id,r.character_guid]);
    if(body.length!==1)throw new NativeTimeConflict('native_time_body_or_boot');
    const followBody=r.actions.some(a=>'decision_id' in a)?await currentBody(conn,r.soul_id,r.character_guid):null;
    for(const a of r.actions){
      if('decision_id' in a){
        const [authority]=await conn.query<RowDataPacket[]>(NATIVE_FOLLOW_TIME_SQL,[a.decision_id]);
        try{
          if(authority.length!==1||!followBody||followBody.boot_id!==r.boot_id||followBody.generation!==r.actor_generation||
            followBody.native_generation!==r.native_generation||followBody.started_ms>a.from_ms)throw Error('missing_authority_or_body');
          validateNativeFollowTime(r,a,authority[0]!);
        }catch{throw new NativeTimeConflict('native_time_follow_authority');}
        continue;
      }
      const [leases]=await conn.query<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(issued_at)*1000 issued_ms,
        UNIX_TIMESTAMP(expires_at)*1000 expiry_ms FROM soul_activity_execution_lease WHERE lease_id=?`,[a.lease_id]);
      if(leases.length!==1)throw new NativeTimeConflict('native_time_missing_lease');
      validateNativeTimeLease(r,a,leases[0]);
      if('kind' in a&&(a.kind==='duel_cast'||a.kind==='duel_melee')){
        const [pair]=await conn.query<RowDataPacket[]>(NATIVE_DUEL_TIME_SQL,[a.lease_id,a.peer_lease_id]);
        validateNativeDuelTime(r,a,pair);
        if(pair.some(l=>!config.cohort.includes(Number(l.soul_id))))throw new NativeTimeConflict('native_time_duel_cohort');
      }
    }
    // The immutable event key handles lost responses and concurrent retries.
    // Only our known event row is locked, not any shared authority table.
    await conn.query(`INSERT IGNORE INTO soul_activity_event
      (event_id,event_type,source,soul_id,correlation_id,summary,detail_json,occurred_at)
      VALUES (?,'native.time.minute','worldserver',?,?,?,CAST(? AS JSON),FROM_UNIXTIME(?/1000))`,
      [id,r.soul_id,r.boot_id,'Bounded native intervals; scoped navigation, casts and impact-bounded melee',detail,r.end_ms]);
    const [stored]=await conn.query<RowDataPacket[]>('SELECT detail_json FROM soul_activity_event WHERE event_id=? FOR UPDATE',[id]);
    const parsed=NativeTimeSchema.safeParse(typeof stored[0]?.detail_json==='string'?JSON.parse(stored[0].detail_json):stored[0]?.detail_json);
    if(!parsed.success||JSON.stringify(parsed.data)!==detail)throw new NativeTimeConflict('native_time_replay_conflict');
    await conn.commit();return {recorded:true,event_id:id,gameplay_certified:false};
  }catch(e){await conn.rollback();throw e;}finally{conn.release();}
}

export const NATIVE_TIME_SQL=`SELECT soul_id,COUNT(*) buckets,
 SUM(JSON_EXTRACT(detail_json,'$.online_ms')) online_ms,SUM(JSON_EXTRACT(detail_json,'$.eligible_ms')) eligible_ms,
 SUM(JSON_EXTRACT(detail_json,'$.productive_navigation_ms')) productive_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_casting_ms'),0)) casting_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_duel_casting_ms'),0)) duel_casting_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_quest_casting_ms'),0)) quest_casting_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_melee_ms'),0)) melee_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_duel_melee_ms'),0)) duel_melee_ms,
 SUM(COALESCE(JSON_EXTRACT(detail_json,'$.productive_follow_navigation_ms'),0)) follow_ms,
 MIN(JSON_EXTRACT(detail_json,'$.start_ms')) first_ms,MAX(JSON_EXTRACT(detail_json,'$.end_ms')) last_ms,
 SUM(JSON_EXTRACT(detail_json,'$.discarded_samples')) discarded
 FROM soul_activity_event WHERE event_type='native.time.minute' AND source='worldserver'
 AND correlation_id=? AND soul_id IN (?) AND occurred_at>FROM_UNIXTIME(?/1000) AND occurred_at<=FROM_UNIXTIME(?/1000)
 AND JSON_EXTRACT(detail_json,'$.start_ms')>=? GROUP BY soul_id LIMIT 101`;
export function summarizeNativeTime(rows:Record<string,any>[],window:{fromMs:number;toMs:number;cohort:number[]}){
  let online=0,eligible=0,productive=0,casting=0,duelCasting=0,questCasting=0,melee=0,duelMelee=0,follow=0,buckets=0,discarded=0,first=Infinity,last=0;
  const souls=new Set<number>(),capacity=window.cohort.length*(window.toMs-window.fromMs);
  let rejected=0,sustainedSouls=0;
  for(const r of rows){
    const values=['buckets','online_ms','eligible_ms','productive_ms','casting_ms','first_ms','last_ms','discarded'].map(k=>Number(k==='casting_ms'?(r[k]??0):r[k]));
    const [n,o,e,p,c,f,l,d]=values;
    const dc=Number(r.duel_casting_ms??0);
    const qc=Number(r.quest_casting_ms??0),m=Number(r.melee_ms??0),dm=Number(r.duel_melee_ms??0);
    const fn=Number(r.follow_ms??0);
    if(!window.cohort.includes(Number(r.soul_id))||souls.has(Number(r.soul_id))||values.some(v=>!Number.isSafeInteger(v)||v<0)||
      [dc,qc,m,dm,fn].some(v=>!Number.isSafeInteger(v)||v<0)||dc+qc>c||dm>m||fn>p||n>1440||n*60000>window.toMs-window.fromMs||o>n*60000||e>o||p+c+m>e||f<window.fromMs||l>window.toMs){rejected++;continue;}
    souls.add(Number(r.soul_id));online+=o;eligible+=e;productive+=p;casting+=c;buckets+=n;discarded+=d;first=Math.min(first,f);last=Math.max(last,l);
    // Gaps are judged per soul: 99 complete souls must not hide one absent one.
    if(n>=1430&&f<=window.fromMs+180000&&l>=window.toMs-180000)sustainedSouls++;
    duelCasting+=dc;
    questCasting+=qc;melee+=m;duelMelee+=dm;follow+=fn;
  }
  const totalProductiveMs=productive+casting+melee;
  const sustainedComplete=window.toMs-window.fromMs===86400000&&window.cohort.length===fixedCohortSize()&&souls.size===fixedCohortSize()&&
    rejected===0&&sustainedSouls===fixedCohortSize()&&
    online>0&&eligible>0&&totalProductiveMs>0&&totalProductiveMs<=eligible;
  return {status:sustainedComplete?'sustained_native_time_observed':rows.length?'partial_native_time_coverage':'coverage_gap',
    productive_hours:sustainedComplete?totalProductiveMs/3600000:null,
    observed_productive_navigation_hours:productive/3600000,observed_online_hours:online/3600000,
    observed_productive_casting_hours:casting/3600000,observed_productive_hours_lower_bound:totalProductiveMs/3600000,
    observed_productive_duel_casting_hours:duelCasting/3600000,
    observed_productive_quest_casting_hours:questCasting/3600000,observed_productive_melee_hours:melee/3600000,
    observed_productive_duel_melee_hours:duelMelee/3600000,
    observed_productive_follow_navigation_hours:follow/3600000,
    observed_eligible_hours:eligible/3600000,observed_navigation_to_eligible_ratio:eligible?productive/eligible:null,
    observed_souls:souls.size,souls_with_sustained_coverage:sustainedSouls,minute_receipts:buckets,discarded_samples:discarded,rejected_aggregates:rejected,
    earliest_interval_start_ms:Number.isFinite(first)?first:null,
    latest_interval_end_ms:last||null,uncovered_or_offline_soul_hours:Math.max(0,capacity-online)/3600000,
    denominator_definition:'Native alive online bot update intervals excluding teleport, flight, transport, trade and human control; independent of consent/budget. Gaps are unknown, not idle.',
    measurement:'Bounded native update lower bound; exact leased navigation, consented original-scope follow navigation, original harvest/quest/paired-duel casts and uninterrupted quest/paired-duel melee frames bounded by actual damaging strikes. Other adapters remain uncovered.',
    covered_productive_sources:['quest_navigation','gather_navigation','follow_navigation','gather_cast','duel_cast','quest_cast','quest_melee','duel_melee'],
    missing_witnesses:sustainedComplete?[]:[...(souls.size?[]:['native_time_receipts']),...(sustainedSouls===fixedCohortSize()?[]:['all_fixed100_time_coverage']),
      'other_adapter_productive_intervals','complete_24_hour_same_revision_window'],
    sustained_window_hours:(window.toMs-window.fromMs)/3600000,
    lease_time_or_uptime_counted_as_productive:false,lifecycle_certified:sustainedComplete};
}
export async function inspectNativeTime(db:Pick<Pool,'query'>,window:{bootId:string;fromMs:number;toMs:number;cohort:number[]}){
  const [rows]=await db.query<RowDataPacket[]>(NATIVE_TIME_SQL,[window.bootId,window.cohort,window.fromMs,window.toMs,window.fromMs]);
  return summarizeNativeTime(rows,window);
}
