import type {Pool,RowDataPacket} from "mysql2/promise";
import {SoulLifeEventSchema,lifeDigest,type SoulLifeEvent} from "./continuous-life.ts";
import {DungeonEncounterRunSchema} from "./dungeon-encounter-store.ts";
import {validateDungeonEncounterTerminal} from "./dungeon-encounter-terminal.ts";
import {DungeonLootReadSchema} from "./dungeon-loot-observation.ts";
import {buildDungeonLootOffers,DungeonLootOriginSchema} from "./dungeon-loot-consent.ts";
import { fixedCohortSize } from "../jev.ts";
import { coreSchemas } from "../core-dialect.ts";
const decode=(raw:unknown):any=>typeof raw==="string"?JSON.parse(raw):raw;

/** Read-only suggestion from a fresh own corpse read plus the immutable
 * already-settled native defeat. Neither source is rewritten or renewed.
 * Claim/dispatch revalidate the real persisted proof under their transaction. */
export async function hydrateDungeonLootOffer(db:Pick<Pool,"query">,event:SoulLifeEvent,
  characterGuid:number,cohort:ReadonlySet<number>,enabled:boolean,nowMs=Date.now()){
  const parsed=DungeonLootReadSchema.safeParse(event.payload.dungeon_loot_read);
  if(!enabled||cohort.size!==fixedCohortSize()||[...cohort].some(n=>!Number.isSafeInteger(n)||n<=0||n>0xffffffff)||
      !cohort.has(event.soul_id)||!parsed.success||parsed.data.character_guid!==characterGuid||
      event.kind!=="quest.snapshot"||event.source.kind!=="native"||event.source.identity!=="worldserver.quest"||
      event.actor_soul_id!==event.soul_id||event.actor_generation!==parsed.data.actor_generation||
      event.authority!=="observed"||event.audience!=="self"||!Number.isSafeInteger(nowMs)||
      event.observed_at_ms>nowMs||event.occurred_at_ms!==parsed.data.loot_observation.observed_at_ms||
      nowMs-event.occurred_at_ms>5000||nowMs+10000>parsed.data.defeat_observed_at_ms+30000)return null;
  const read=parsed.data;
  const [rows]=await db.query<RowDataPacket[]>(`SELECT e.*,m.detail_json claim_detail,
    UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms
    FROM soul_activity_execution_lease l
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=l.boot_id
    JOIN soul_playerbot p ON p.soul_id=l.soul_id AND p.character_guid=l.character_guid
    JOIN ${coreSchemas().characters}.characters ch ON ch.guid=p.character_guid AND ch.online=1
    JOIN soul_life_decision d ON d.decision_id=l.decision_id AND d.soul_id=l.soul_id
      AND d.state='committed' AND d.model='gpt-5.6-luna'
    JOIN soul_life_event e ON e.event_id=l.terminal_event_id AND e.actor_soul_id=l.soul_id
    JOIN soul_activity_event m ON m.correlation_id=l.lease_id AND m.soul_id=l.soul_id
      AND m.event_type='dungeon.encounter.claimed'
    WHERE l.lease_id=? AND l.soul_id=? AND l.boot_id=? AND l.character_guid=?
      AND l.actor_generation=? AND l.adapter='dungeon_encounter' AND l.state='failed'
      AND NOT EXISTS (SELECT 1 FROM soul_life_event later WHERE later.actor_soul_id=l.soul_id
        AND later.source_kind='native' AND later.source_identity='worldserver.quest' AND later.source_boot_id=l.boot_id
        AND later.event_kind='quest.snapshot' AND later.audience='self' AND later.authority='observed'
        AND (later.occurred_at_ms>? OR (later.occurred_at_ms=? AND later.observed_at_ms>?))) LIMIT 2`,
    [read.defeat_lease_id,event.soul_id,event.source.boot_id,characterGuid,event.actor_generation,
      event.occurred_at_ms,event.occurred_at_ms,event.observed_at_ms]);
  if(rows.length!==1)return null;
  try{
    const row=rows[0]!,source=SoulLifeEventSchema.parse({event_id:row.event_id,soul_id:event.soul_id,
      source:{kind:row.source_kind,identity:row.source_identity,boot_id:row.source_boot_id},dedupe_key:row.dedupe_key,
      kind:row.event_kind,actor_soul_id:Number(row.actor_soul_id),actor_generation:Number(row.actor_generation),
      occurred_at_ms:Number(row.occurred_at_ms),observed_at_ms:Number(row.observed_at_ms),audience:row.audience,
      authority:row.authority,payload_version:Number(row.payload_version),payload:decode(row.payload_json)});
    const claim=decode(row.claim_detail),run=DungeonEncounterRunSchema.parse(decode(claim.run_json));
    const b=run.bindings.find(b=>b.lease_id===read.defeat_lease_id);
    if(!b||claim.native_outcome_observed!==false||run.boot_id!==event.source.boot_id||run.encounter_id!==read.encounter_id||
        b.soul_id!==event.soul_id||b.observation.instance.character_guid!==characterGuid||
        b.observation.instance.native_generation!==read.native_generation||
        lifeDigest(read.member_character_guids)!==lifeDigest(run.bindings.map(b=>b.observation.instance.character_guid).sort((a,b)=>a-b)))return null;
    const receipt=validateDungeonEncounterTerminal(source,{leaseId:read.defeat_lease_id,encounterId:run.encounter_id,
      dispatchId:read.dispatch_id,characterGuid,nativeGeneration:read.native_generation,actorGeneration:read.actor_generation,
      targetGuid:b.observation.target.guid,targetEntry:b.observation.target.entry,issuedAtMs:Number(row.issued_ms),
      expiresAtMs:Number(row.expiry_ms),mapId:b.observation.instance.map_id,instanceId:b.observation.instance.instance_id,
      groupGuid:b.observation.instance.group_guid,phaseMask:b.observation.instance.actor_phase_mask,targetPhaseMask:b.observation.target.phase_mask});
    if(!receipt.defeat||receipt.defeat.action_id!==read.defeat_action_id||receipt.defeat.observed_at_ms!==read.defeat_observed_at_ms)return null;
    const origin=DungeonLootOriginSchema.parse({event:source,member_character_guids:read.member_character_guids,
      map_id:b.observation.instance.map_id,instance_id:b.observation.instance.instance_id,group_guid:b.observation.instance.group_guid,
      phase_mask:b.observation.instance.actor_phase_mask,target_phase_mask:b.observation.target.phase_mask});
    const bound={...event,payload:{...event.payload,dungeon_loot_origin:origin}};
    const offer=buildDungeonLootOffers({event:bound,characterGuid,nativeGeneration:read.native_generation,
      bootId:event.source.boot_id,cohort,nowMs})[0];
    return offer?{origin,offer}:null;
  }catch{return null;}
}
