import { z } from "zod";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { recordSoulActivity } from "../activity.ts";
import { lifeDigest, SoulLifeDecisionSchema, SoulLifeEventSchema } from "./continuous-life.ts";
import { DungeonEncounterRunSchema, DungeonEncounterClaimError } from "./dungeon-encounter-store.ts";
import { dungeonEncounterIdentity, DungeonEncounterObservationSchema, validateDungeonEncounterScope } from "./dungeon-encounter-consent.ts";
import { encodeDungeonEncounter } from "./dungeon-encounter-transport.ts";
import { RecoveryObservationSchema } from "./recovery.ts";
import { fixedCohortSize } from "../jev.ts";

const uuid=z.string().uuid();
export const DungeonEncounterCurrentSchema=z.object({boot_id:uuid,encounter_id:uuid,dispatch_id:uuid,
  lease_ids:z.array(uuid).length(5).refine(ids=>new Set(ids).size===5)}).strict();
export type DungeonEncounterCurrent=z.infer<typeof DungeonEncounterCurrentSchema>;
export const DungeonEncounterConsumeSchema=DungeonEncounterCurrentSchema.extend({owner_soul_id:z.number().int().safe().positive(),
  owner_lease_id:uuid,wire:z.string().min(1).max(2048)}).strict();
const ConsumeSchema=DungeonEncounterConsumeSchema;
export type DungeonEncounterConsume=z.infer<typeof ConsumeSchema>;
export const DungeonEncounterMeleeActionSchema=DungeonEncounterConsumeSchema.extend({action_id:uuid}).strict();
export const DungeonEncounterApproachActionSchema=DungeonEncounterMeleeActionSchema;
export const DungeonEncounterCastActionSchema=DungeonEncounterMeleeActionSchema.extend({
  spell_id:z.number().int().min(1).max(4294967295),recipient_guid:z.string().regex(/^[0-9a-f]{16}$/),heal:z.boolean()}).strict();
const deny=():never=>{throw new DungeonEncounterClaimError();};
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;
const validCohort=(cohort:ReadonlySet<number>)=>cohort.size===fixedCohortSize()&&[...cohort].every(id=>Number.isSafeInteger(id)&&id>0);
function eventFrom(row:RowDataPacket,origin=false){
  return SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:Number(row.actor_soul_id),
    source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},dedupe_key:row.dedupe_key,
    kind:row.event_kind,actor_soul_id:Number(row.actor_soul_id),actor_generation:Number(origin?row.origin_actor_generation:row.actor_generation),
    occurred_at_ms:Number(row.occurred_at_ms),observed_at_ms:Number(row.observed_at_ms),audience:row.audience,
    authority:row.authority,payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
}

/** Durable consent/dispatch currency, not native eligibility or encounter
 * permission. During combat admission-only target observations may be absent;
 * native owners must synchronously validate target/phase and all-five fresh
 * ledgers before EACH motor action. No observation/lease lifetime is renewed. */
async function readCurrent(db:Pick<Pool,"execute">,input:DungeonEncounterCurrent,cohort:ReadonlySet<number>,locking=false){
  if(!validCohort(cohort))deny();
  const placeholders=input.lease_ids.map(()=>"?").join(",");
  if(locking){
    const [runtime]=await db.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");
    if(runtime[0]?.boot_id!==input.boot_id)deny();
    const [owners]=await db.execute<RowDataPacket[]>(`SELECT soul_id,activity_id FROM soul_activity_execution_lease
      WHERE lease_id IN (${placeholders}) ORDER BY soul_id LIMIT 6`,input.lease_ids);
    if(owners.length!==5||new Set(owners.map(r=>Number(r.soul_id))).size!==5||owners.some(r=>!cohort.has(Number(r.soul_id))))deny();
    // Same cancellation/appraisal lock order as claim/dispatch: all owner
    // life rows precede plan/lease/marker locks, even for reversed inputs.
    for(const owner of owners){
      const [life]=await db.execute<RowDataPacket[]>("SELECT active_activity_id FROM soul_life_state WHERE soul_id=? FOR UPDATE",[owner.soul_id]);
      if(life[0]?.active_activity_id!==owner.activity_id)deny();
    }
  }
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT l.*,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms,
      a.scope_json,UNIX_TIMESTAMP(a.expires_at)*1000 plan_expiry_ms,d.result_json,d.result_hash,
      UNIX_TIMESTAMP(d.committed_at)*1000 committed_ms,e.event_id,e.source_kind,e.source_identity,e.source_boot_id,
      e.dedupe_key,e.event_kind,e.actor_soul_id,e.actor_generation origin_actor_generation,e.occurred_at_ms,
      e.observed_at_ms,e.audience,e.authority,e.payload_version,e.payload_json,
      m.detail_json claim_detail,x.detail_json dispatch_detail
    FROM soul_activity_execution_lease l
    JOIN soul_activity_plan a ON a.activity_id=l.activity_id AND a.soul_id=l.soul_id AND a.version=l.activity_version
      AND a.parent_decision_id=l.decision_id AND a.adapter='dungeon_encounter' AND a.state='active' AND a.expires_at>NOW(3)
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_life_event e ON e.event_id=d.trigger_event_id
    JOIN soul_life_state s ON s.soul_id=l.soul_id AND s.active_activity_id=l.activity_id
    JOIN soul_playerbot p ON p.soul_id=l.soul_id AND p.character_guid=l.character_guid
    JOIN acore_characters.characters body ON body.guid=p.character_guid AND body.online=1
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id AND m.event_type='dungeon.encounter.claimed'
    JOIN soul_activity_event x ON x.correlation_id=l.lease_id AND x.soul_id=l.soul_id AND x.event_type='dungeon.encounter.dispatch_committed'
    WHERE l.lease_id IN (${placeholders}) AND l.boot_id=? AND l.adapter='dungeon_encounter'
      AND l.state='acknowledged' AND l.expires_at>NOW(3) ORDER BY l.soul_id LIMIT 6${locking?" FOR UPDATE":""}`,
  [...input.lease_ids,input.boot_id]);
  if(rows.length!==5||new Set(rows.map(r=>Number(r.soul_id))).size!==5)deny();
  const now=Date.now();let runDigest:string|undefined;
  let dispatch:ReturnType<typeof encodeDungeonEncounter>|undefined;
  for(const row of rows){
    if(!cohort.has(Number(row.soul_id)))deny();
    const claimed=decode(row.claim_detail),committed=decode(row.dispatch_detail);
    const run=DungeonEncounterRunSchema.parse(decode(claimed.run_json));
    const digest=lifeDigest(run);
    if(run.boot_id!==input.boot_id||run.encounter_id!==input.encounter_id||
        claimed.native_outcome_observed!==false||committed.native_outcome_observed!==false||
        committed.boot_id!==input.boot_id||committed.dispatch_id!==input.dispatch_id||
        lifeDigest(decode(committed.run_json))!==digest||(runDigest!==undefined&&runDigest!==digest))deny();
    runDigest=digest;
    const b=run.bindings.find(b=>b.lease_id===row.lease_id)??deny();
    if(b.soul_id!==Number(row.soul_id)||b.activity_id!==row.activity_id||b.activity_version!==Number(row.activity_version)||
        b.decision_id!==row.decision_id||b.observation.instance.character_guid!==Number(row.character_guid)||
        b.observation.instance.actor_generation!==Number(row.actor_generation)||b.observation.target.entry!==Number(row.target_id)||
        run.expires_at_ms!==Number(row.expiry_ms)||run.expires_at_ms>Number(row.plan_expiry_ms))deny();
    const decision=SoulLifeDecisionSchema.parse(decode(row.result_json)),origin=eventFrom(row,true);
    if(decision.decision_id!==b.decision_id||decision.activity?.activity_id!==b.activity_id||
        lifeDigest(decision)!==row.result_hash||lifeDigest(decision.activity.scope)!==lifeDigest(decode(row.scope_json))||
        run.expires_at_ms>Number(row.committed_ms)+decision.activity.expires_after_ms)deny();
    const offer=validateDungeonEncounterScope(decision,origin,Number(row.committed_ms));
    if(offer.encounter_id!==input.encounter_id||offer.boot_id!==input.boot_id||run.expires_at_ms>offer.expires_at_ms||
        lifeDigest(dungeonEncounterIdentity(DungeonEncounterObservationSchema.parse(origin.payload.dungeon_encounter_observation)))!==
        lifeDigest(dungeonEncounterIdentity(b.observation)))deny();
    const [latest]=await db.execute<RowDataPacket[]>(`SELECT * FROM soul_life_event WHERE source_kind='native'
      AND source_identity='worldserver.quest' AND source_boot_id=? AND actor_soul_id=? AND event_kind='quest.snapshot'
      AND audience='self' AND authority='observed' ORDER BY occurred_at_ms DESC,observed_at_ms DESC,event_id DESC LIMIT 1${locking?" FOR UPDATE":""}`,
    [input.boot_id,b.soul_id]);
    if(!latest[0])deny();const current=eventFrom(latest[0]!);
    if(current.actor_generation!==b.observation.instance.actor_generation||current.observed_at_ms>now||
        current.occurred_at_ms<origin.occurred_at_ms)deny();
    if(current.payload.dungeon_encounter_observation!=null){
      const o=DungeonEncounterObservationSchema.parse(current.payload.dungeon_encounter_observation);
      if(lifeDigest(dungeonEncounterIdentity(o))!==lifeDigest(dungeonEncounterIdentity(b.observation)))deny();
    }else{
      const recovery=RecoveryObservationSchema.parse(current.payload.recovery),i=b.observation.instance;
      if(recovery.generation!==i.actor_generation||recovery.native_generation!==i.native_generation||
          recovery.map_id!==i.map_id||recovery.instance_id!==i.instance_id||!recovery.in_dungeon||!recovery.grouped)deny();
    }
    dispatch=encodeDungeonEncounter({run,dispatch_id:input.dispatch_id,native_execution_observed:false},now);
    if(dispatch.members.some(m=>!input.lease_ids.includes(m.lease_id)))deny();
  }
  if(!dispatch)deny();return dispatch!;
}
const consumedDetail=(input:DungeonEncounterCurrent,wire:string)=>({boot_id:input.boot_id,encounter_id:input.encounter_id,
  dispatch_id:input.dispatch_id,wire_hash:lifeDigest(wire),native_outcome_observed:false});

/** Read-only pickup of persisted, unconsumed dispatches. This does not claim,
 * approve, refresh a lease or resume a partially consumed run after restart.
 * Lua still needs five real owner reservations before any DB consume. */
export async function listPendingDungeonEncounterDispatches(db:Pool,bootId:string,cohort:ReadonlySet<number>){
  const result:ReturnType<typeof encodeDungeonEncounter>[]=[];
  if(!uuid.safeParse(bootId).success||!validCohort(cohort))return result;
  const c=await db.getConnection();
  try{
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await c.beginTransaction();
    const [rows]=await c.execute<RowDataPacket[]>(`SELECT x.detail_json FROM soul_activity_event x
      JOIN soul_activity_execution_lease l ON l.lease_id=x.correlation_id AND l.soul_id=x.soul_id
      JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
      WHERE x.event_type='dungeon.encounter.dispatch_committed' AND l.boot_id=?
        AND l.adapter='dungeon_encounter' AND l.state='acknowledged' AND l.expires_at>NOW(3)
      ORDER BY x.occurred_at DESC,x.event_id DESC LIMIT 50`,[bootId]);
    const seen=new Set<string>();
    for(const row of rows){
      if(result.length===10)break;
      try{
        const detail=decode(row.detail_json),dispatchId=uuid.parse(detail.dispatch_id);
        if(seen.has(dispatchId))continue;seen.add(dispatchId);
        const run=DungeonEncounterRunSchema.parse(decode(detail.run_json));
        if(detail.boot_id!==bootId||run.boot_id!==bootId||detail.native_outcome_observed!==false)continue;
        const input={boot_id:bootId,encounter_id:run.encounter_id,dispatch_id:dispatchId,
          lease_ids:run.bindings.map(b=>b.lease_id)};
        const placeholders=input.lease_ids.map(()=>"?").join(",");
        const [consumed]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_activity_event
          WHERE event_type='dungeon.encounter.owner_consumed' AND correlation_id IN (${placeholders}) LIMIT 1`,input.lease_ids);
        if(consumed.length)continue; // uncertain/partial consumption is never replayed
        result.push(await readCurrent(c,input,cohort));
      }catch(error){
        if(!(error instanceof DungeonEncounterClaimError||error instanceof z.ZodError||
          error instanceof SyntaxError||error instanceof Error&&error.message==="dungeon_encounter_transport_unavailable"))throw error;
      }
    }
    await c.commit();return result;
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}

/** Acknowledged dispatch is not consumption. No response loss, process
 * restart, changed run/lease or concurrent request may consume this owner twice.
 * Native code must first reserve its local durable replay marker too. */
export async function consumeDungeonEncounterOwner(db:Pool,raw:DungeonEncounterConsume,cohort:ReadonlySet<number>){
  const input=ConsumeSchema.parse(raw);if(!validCohort(cohort))deny();
  for(let attempt=0;attempt<4;attempt++){
    const c:PoolConnection=await db.getConnection();
    try{
      await c.beginTransaction();const current=await readCurrent(c,input,cohort,true);
      const owner=current.members.find(m=>m.soul_id===input.owner_soul_id&&m.lease_id===input.owner_lease_id);
      if(!owner||owner.wire!==input.wire)deny();
      const [prior]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_activity_event
        WHERE event_type='dungeon.encounter.owner_consumed' AND correlation_id=? FOR UPDATE`,[owner!.lease_id]);
      if(prior.length)deny();
      if(!await recordSoulActivity(c,{eventType:"dungeon.encounter.owner_consumed",source:"coordination",soulId:owner!.soul_id,
        correlationId:owner!.lease_id,summary:"One exact owner dispatch consumed durably; native gameplay unobserved.",
        detail:consumedDetail(input,owner!.wire)}))deny();
      await c.commit();
      if(owner!.soul_id===current.members[4]?.soul_id&&Math.floor(Date.now()/1000)%5===4)await new Promise(r=>setTimeout(r,1100));
      return {consumed:true as const,native_execution_observed:false as const};
    }catch(error:any){
      await c.rollback();
      if(attempt<3&&(error?.errno===1213||error?.code==="ER_LOCK_DEADLOCK")){
        await new Promise(r=>setTimeout(r,20*(attempt+1)));
        continue;
      }
      throw error;
    }finally{c.release();}
  }
  deny();
}

/** All five durable consumes and approvals must remain current. This is a
 * supplement to synchronous owner-native checks, never a cached motor permit. */
export async function currentDungeonEncounter(db:Pool,raw:DungeonEncounterCurrent,cohort:ReadonlySet<number>):Promise<boolean>{
  const parsed=DungeonEncounterCurrentSchema.safeParse(raw);if(!parsed.success||!validCohort(cohort))return false;
  // One read-only repeatable-read view for all five approvals and markers.
  // Currency polling never serializes the entire party behind write locks.
  const c=await db.getConnection();
  try{
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await c.beginTransaction();const input=parsed.data,current=await readCurrent(c,input,cohort);
    for(const owner of current.members){
      const [markers]=await c.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
        WHERE event_type='dungeon.encounter.owner_consumed' AND correlation_id=? AND soul_id=?`,[owner.lease_id,owner.soul_id]);
      if(markers.length!==1||lifeDigest(decode(markers[0]!.detail_json))!==lifeDigest(consumedDetail(input,owner.wire)))deny();
    }
    await c.commit();return true;
  }catch{await c.rollback();return false;}finally{c.release();}
}

/** One finite base-weapon action, not a renewable encounter permit. All five
 * independent approvals and consumes are checked under cancellation locks. */
export async function authorizeDungeonEncounterMeleeAction(db:Pool,raw:unknown,cohort:ReadonlySet<number>){
  return authorizeDungeonEncounterAction(db,raw,cohort,"melee");
}
export async function authorizeDungeonEncounterApproachAction(db:Pool,raw:unknown,cohort:ReadonlySet<number>){
  return authorizeDungeonEncounterAction(db,raw,cohort,"approach");
}
export async function authorizeDungeonEncounterCastAction(db:Pool,raw:unknown,cohort:ReadonlySet<number>){
  return authorizeDungeonEncounterAction(db,raw,cohort,"cast");
}
async function authorizeDungeonEncounterAction(db:Pool,raw:unknown,cohort:ReadonlySet<number>,kind:"melee"|"approach"|"cast"){
  const cast=kind==="cast"?DungeonEncounterCastActionSchema.parse(raw):null;
  const input=cast??DungeonEncounterMeleeActionSchema.parse(raw);if(!validCohort(cohort))deny();
  const c=await db.getConnection();
  try {
    await c.beginTransaction();const current=await readCurrent(c,input,cohort,true);
    const owner=current.members.find(m=>m.soul_id===input.owner_soul_id&&m.lease_id===input.owner_lease_id);
    if(!owner||owner.wire!==input.wire)deny();
    // The canonical transport binds role as well as exact owner/lease/target.
    const roster=owner!.wire.split("|")[14]!.split(";");
    const role=roster.find(m=>m.split(":")[0]===String(owner!.character_guid))?.split(":")[3];
    if(cast){
      if(cast.heal){
        if(role!=="4"||!current.members.some(m=>Number(m.character_guid).toString(16).padStart(16,"0")===cast.recipient_guid))deny();
      }else if((role!=="2"&&role!=="8")||cast.recipient_guid!==owner!.wire.split("|")[12])deny();
    }else if(role!=="2"&&role!=="8"&&(kind!=="approach"||role!=="4"))deny();
    for(const member of current.members){
      const [markers]=await c.execute<RowDataPacket[]>(`SELECT detail_json FROM soul_activity_event
        WHERE event_type='dungeon.encounter.owner_consumed' AND correlation_id=? AND soul_id=? FOR UPDATE`,
      [member.lease_id,member.soul_id]);
      if(markers.length!==1||lifeDigest(decode(markers[0]!.detail_json))!==lifeDigest(consumedDetail(input,member.wire)))deny();
    }
    const [prior]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_activity_event
      WHERE event_type IN ('dungeon.encounter.melee_authorized','dungeon.encounter.approach_authorized','dungeon.encounter.cast_authorized')
      AND correlation_id=? FOR UPDATE`,[input.action_id]);
    const [count]=await c.execute<RowDataPacket[]>(`SELECT COUNT(*) n FROM soul_activity_event
      WHERE event_type=? AND soul_id=?
      AND JSON_UNQUOTE(JSON_EXTRACT(detail_json,'$.owner_lease_id'))=?`,[`dungeon.encounter.${kind}_authorized`,owner!.soul_id,owner!.lease_id]);
    if(prior.length||Number(count[0]?.n)>=128)deny();
    const expires=Math.min(current.expires_at_ms,Date.now()+(cast?8000:2000));
    const castBinding:Record<string,string|number|boolean>=cast?{spell_id:cast.spell_id,recipient_guid:cast.recipient_guid,heal:cast.heal}:{};
    if(!await recordSoulActivity(c,{eventType:kind==="melee"?"dungeon.encounter.melee_authorized":kind==="cast"?"dungeon.encounter.cast_authorized":"dungeon.encounter.approach_authorized",source:"coordination",
      soulId:owner!.soul_id,correlationId:input.action_id,summary:`One finite native ${kind} action authorized; execution unobserved.`,
      detail:{...consumedDetail(input,owner!.wire),...castBinding,action_id:input.action_id,owner_lease_id:owner!.lease_id,
        expires_at_ms:expires,native_execution_observed:false}}))deny();
    await c.commit();
    return {...castBinding,action_id:input.action_id,owner_lease_id:owner!.lease_id,wire:owner!.wire,expires_at_ms:expires,
      native_execution_observed:false as const};
  }catch(error){await c.rollback();throw error}finally{c.release()}
}
