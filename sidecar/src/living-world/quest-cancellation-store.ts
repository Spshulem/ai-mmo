import {z} from "zod";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {payloadHash,WorkConflict} from "./actions.ts";
import {ProposalSchema} from "./commitments.ts";
import {questTermsHash} from "./quest-evidence.ts";
import {NativeSessionStore} from "./native-sessions.ts";
import {readQuestRecovery} from "./quest-recovery.ts";
import {QuestCancellationIntent,QuestCancellationReceipt,validateQuestCancellation} from "./quest-cancellation.ts";
import {readNativeObjective,readNativeQuestCancellation} from "../native-objective-reader.ts";

const id=z.number().int().positive().max(0xffffffff),version=z.number().int().nonnegative().safe();
export const CancellationRequest=z.object({cancellation_id:z.string().uuid(),commitment_id:z.string().uuid(),
  boot_id:z.string().uuid(),soul_id:id,expected_version:version}).strict();
const Plan=z.object({available:z.literal(true),commitment_id:z.string().uuid(),boot_id:z.string().uuid(),
  state:z.literal("indeterminate"),version,quest_id:id,group_id:id,deadline_ms:z.number().int().positive().safe(),terms_hash:z.string().regex(/^[a-f0-9]{64}$/),
  first_soul:id,first_guid:id,first_generation:version,second_soul:id,second_guid:id,second_generation:version});
const Stored=z.object({format:z.literal("quest-cancellation-intent-v1"),request:CancellationRequest,
  intent:QuestCancellationIntent,terms_hash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const AcknowledgementRequest=CancellationRequest.extend({acknowledgement_id:z.string().uuid()});
const Acknowledgement=z.object({format:z.literal("quest-cancellation-ack-v1"),request:CancellationRequest,
  intent_hash:z.string().regex(/^[a-f0-9]{64}$/),receipt:QuestCancellationReceipt}).strict();
type Request=z.infer<typeof CancellationRequest>;
const decode=(raw:unknown)=>typeof raw==="string"?JSON.parse(raw):raw;

/** Persists authority before a native send. No dispatch or reservation writes.
 * An exact duplicate returns the original intent for reconciliation, never a
 * renewed command lease. Expired/uncertain operations require reconciliation.
 */
export class QuestCancellationStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private trialId:string|undefined,
    private clock=Date.now,private observe=readNativeObjective,private recover=readQuestRecovery,
    private readCancellation=readNativeQuestCancellation){}
  private async prior(c:PoolConnection,q:Request){
    const [rows]=await c.execute<RowDataPacket[]>("SELECT payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE",[q.cancellation_id]);
    if(!rows[0])return null;
    const raw=decode(rows[0].payload_json),stored=Stored.parse(raw);
    if(payloadHash(raw)!==rows[0].payload_hash||payloadHash(stored.request)!==payloadHash(q))throw new WorkConflict("cancellation identity reused");
    return stored;
  }
  async issue(raw:unknown){
    const q=CancellationRequest.parse(raw);
    if(!this.trialId||q.commitment_id!==this.trialId||!this.cohort.has(q.soul_id))throw new WorkConflict("cancellation trial not authorized");
    const initial=await this.db.getConnection();
    try{
      const previous=await this.prior(initial,q);
      if(previous)return {intent:previous.intent,duplicate:true,command_authorized:false as const};
    }finally{initial.release();}
    // Preflight is evidence, not a lock or mutation. Revalidate durable state
    // below; the native action independently checks actual ownership/group.
    const p=Plan.parse(await this.recover(this.db,this.cohort,{boot_id:q.boot_id,soul_id:q.soul_id},this.clock,undefined,q.commitment_id));
    if(p.commitment_id!==q.commitment_id||p.boot_id!==q.boot_id||p.version!==q.expected_version||this.clock()<p.deadline_ms)
      throw new WorkConflict("cancellation is not overdue reconciliation");
    const actors=[{soul:p.first_soul,guid:p.first_guid,generation:p.first_generation},
      {soul:p.second_soul,guid:p.second_guid,generation:p.second_generation}].sort((a,b)=>a.soul-b.soul);
    const actor=actors.find(a=>a.soul===q.soul_id);
    if(!actor||new Set(actors.map(a=>a.soul)).size!==2||new Set(actors.map(a=>a.guid)).size!==2||actors.some(a=>!this.cohort.has(a.soul)))
      throw new WorkConflict("cancellation participants changed");
    const objective=await this.observe(actor.guid);
    if(!objective.available||!objective.ownership_observed||objective.commitment_id!==q.commitment_id||objective.quest_id!==p.quest_id||objective.in_combat)
      throw new WorkConflict("owned objective not observed");
    const c=await this.db.getConnection(),native=new NativeSessionStore(this.db,this.cohort,this.clock);
    try{
      await c.beginTransaction();
      const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE",[q.commitment_id]);
      const row=rows[0];
      if(!row||row.state!=="indeterminate"||Number(row.version)!==q.expected_version||Number(row.deadline_ms)!==p.deadline_ms)
        throw new WorkConflict("commitment changed during cancellation preflight");
      const proposal=ProposalSchema.parse(decode(row.proposal_json));
      if(payloadHash(proposal)!==row.proposal_hash||questTermsHash(proposal)!==p.terms_hash||proposal.commitment_id!==q.commitment_id||
        proposal.participants.length!==2||actors.some(a=>!proposal.participants.includes(a.soul)))throw new WorkConflict("cancellation terms changed");
      const previous=await this.prior(c,q);
      if(previous){await c.commit();return {intent:previous.intent,duplicate:true,command_authorized:false as const};}
      if(await native.currentBoot(c)!==q.boot_id)throw new WorkConflict("cancellation boot changed");
      const [members]=await c.execute<RowDataPacket[]>(`SELECT p.soul_id,p.accepted,p.reserved_soul_id,m.character_guid
        FROM soul_commitment_participant p JOIN soul_playerbot m ON m.soul_id=p.soul_id
        WHERE p.commitment_id=? ORDER BY p.soul_id FOR SHARE`,[q.commitment_id]);
      if(members.length!==2)throw new WorkConflict("cancellation reservation missing");
      for(const a of actors){
        const member=members.find(m=>Number(m.soul_id)===a.soul),current=await native.currentActor(c,a.soul);
        if(!member||!member.accepted||Number(member.reserved_soul_id)!==a.soul||Number(member.character_guid)!==a.guid||
          !current||current.boot_id!==q.boot_id||current.character_guid!==a.guid||current.generation!==a.generation)
          throw new WorkConflict("cancellation actor or reservation changed");
      }
      // Serializing on the commitment also prevents distinct IDs from creating
      // multiple command leases for one participant at the same version.
      const [issued]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_world_event
        WHERE actor_soul_id=? AND JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.format'))='quest-cancellation-intent-v1'
        AND JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.intent.commitment_id'))=?
        AND JSON_EXTRACT(payload_json,'$.intent.expected_version')=? LIMIT 1 FOR SHARE`,[q.soul_id,q.commitment_id,q.expected_version]);
      if(issued.length)throw new WorkConflict("existing cancellation requires reconciliation");
      const now=this.clock();if(now<p.deadline_ms)throw new WorkConflict("cancellation clock changed");
      const intent=QuestCancellationIntent.parse({...q,character_guid:actor.guid,generation:actor.generation,quest_id:p.quest_id,group_id:p.group_id,
        issued_ms:now,expires_ms:now+30000});
      const record=Stored.parse({format:"quest-cancellation-intent-v1",request:q,intent,terms_hash:p.terms_hash}),hash=payloadHash(record);
      await c.execute(`INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json)
        VALUES(?,?,?,?,CAST(? AS JSON)) ON DUPLICATE KEY UPDATE event_id=event_id`,[q.cancellation_id,q.soul_id,now,hash,JSON.stringify(record)]);
      const saved=await this.prior(c,q);
      if(!saved||payloadHash(saved)!==hash)throw new WorkConflict("cancellation journal conflict");
      await c.commit();
      return {intent,duplicate:false,command_authorized:true as const};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  async acknowledge(raw:unknown){
    const {acknowledgement_id,...q}=AcknowledgementRequest.parse(raw);
    if(!this.trialId||q.commitment_id!==this.trialId||!this.cohort.has(q.soul_id))throw new WorkConflict("cancellation trial not authorized");
    const storedAck=async(c:PoolConnection)=>{
      const [rows]=await c.execute<RowDataPacket[]>("SELECT payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE",[acknowledgement_id]);
      if(!rows[0])return null;
      const record=decode(rows[0].payload_json),ack=Acknowledgement.parse(record);
      if(payloadHash(record)!==rows[0].payload_hash||payloadHash(ack.request)!==payloadHash(q))throw new WorkConflict("acknowledgement identity reused");
      return ack;
    };
    const result=(ack:z.infer<typeof Acknowledgement>,duplicate:boolean)=>({acknowledged:true as const,duplicate,
      observed_ms:ack.receipt.observed_ms,group_release_authorized:false as const,reservation_release_authorized:false as const});
    const initial=await this.db.getConnection();let original:z.infer<typeof Stored>;
    try{
      const duplicate=await storedAck(initial);if(duplicate)return result(duplicate,true);
      const intent=await this.prior(initial,q);if(!intent)throw new WorkConflict("durable cancellation intent missing");original=intent;
    }finally{initial.release();}
    // Read the mapped native body, never a caller-supplied GUID or receipt.
    const snapshot=await this.readCancellation(original.intent.character_guid);
    if(!snapshot.available||!validateQuestCancellation(original.intent,snapshot.receipt,this.clock()).acknowledged)
      throw new WorkConflict("native cancellation not acknowledged");
    const c=await this.db.getConnection(),native=new NativeSessionStore(this.db,this.cohort,this.clock);
    try{
      await c.beginTransaction();
      const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE",[q.commitment_id]);
      const row=rows[0];
      if(!row||row.state!=="indeterminate"||Number(row.version)!==q.expected_version)throw new WorkConflict("cancellation commitment changed");
      const duplicate=await storedAck(c);if(duplicate){await c.commit();return result(duplicate,true);}
      const intent=await this.prior(c,q);
      if(!intent||payloadHash(intent)!==payloadHash(original))throw new WorkConflict("cancellation intent changed");
      const proposal=ProposalSchema.parse(decode(row.proposal_json));
      if(proposal.commitment_id!==q.commitment_id||!proposal.participants.includes(q.soul_id)||payloadHash(proposal)!==row.proposal_hash||questTermsHash(proposal)!==intent.terms_hash)
        throw new WorkConflict("cancellation terms changed");
      if(await native.currentBoot(c)!==q.boot_id)throw new WorkConflict("cancellation boot changed");
      const current=await native.currentActor(c,q.soul_id);
      const [actors]=await c.execute<RowDataPacket[]>(`SELECT p.accepted,p.reserved_soul_id,m.character_guid
        FROM soul_commitment_participant p JOIN soul_playerbot m ON m.soul_id=p.soul_id
        WHERE p.commitment_id=? AND p.soul_id=? FOR SHARE`,[q.commitment_id,q.soul_id]);
      if(!current||current.boot_id!==q.boot_id||current.character_guid!==intent.intent.character_guid||current.generation!==intent.intent.generation||
         actors.length!==1||!actors[0]!.accepted||Number(actors[0]!.reserved_soul_id)!==q.soul_id||Number(actors[0]!.character_guid)!==current.character_guid)
        throw new WorkConflict("cancellation actor changed");
      if(!validateQuestCancellation(intent.intent,snapshot.receipt,this.clock()).acknowledged)throw new WorkConflict("cancellation acknowledgement expired while recording");
      const [existing]=await c.execute<RowDataPacket[]>(`SELECT event_id FROM soul_world_event WHERE actor_soul_id=?
        AND JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.format'))='quest-cancellation-ack-v1'
        AND JSON_UNQUOTE(JSON_EXTRACT(payload_json,'$.request.cancellation_id'))=? LIMIT 1 FOR SHARE`,[q.soul_id,q.cancellation_id]);
      if(existing.length)throw new WorkConflict("cancellation acknowledgement already recorded under another identity");
      const record=Acknowledgement.parse({format:"quest-cancellation-ack-v1",request:q,intent_hash:payloadHash(intent),receipt:snapshot.receipt}),hash=payloadHash(record);
      await c.execute(`INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json)
        VALUES(?,?,?,?,CAST(? AS JSON)) ON DUPLICATE KEY UPDATE event_id=event_id`,[acknowledgement_id,q.soul_id,snapshot.receipt.observed_ms,hash,JSON.stringify(record)]);
      const saved=await storedAck(c);if(!saved||payloadHash(saved)!==hash)throw new WorkConflict("cancellation acknowledgement journal conflict");
      await c.commit();return result(record,false);
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
