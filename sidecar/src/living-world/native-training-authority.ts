import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {CraftTrainingReceipt} from './craft-training.ts';
import type {TrainingAuthority} from './craft-training-store.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {ProposalSchema} from './commitments.ts';
import {payloadHash,WorkConflict} from './actions.ts';
const id=z.number().int().positive().max(0xffffffff),money=z.number().int().nonnegative().max(2147483647);
const Offer=z.object({kind:z.literal('craft_training_offer'),event_id:z.string().uuid(),boot_id:z.string().uuid(),
  soul_id:id,character_guid:id,generation:z.number().int().nonnegative().safe(),trainer_guid:id,spell_id:id,
  skill_id:z.number().int().refine(n=>[164,165,171,197,202,755,773].includes(n)),
  observed_ms:z.number().int().positive().safe(),quoted_cost:money,money_before:money,
  max_cost:money,reserve_gold:money,attempted:z.literal(false),learned:z.literal(false)}).strict();
const Result=z.object({kind:z.literal('craft_training_result'),event_id:z.string().uuid(),receipt:CraftTrainingReceipt}).strict();
export const NativeTrainingEvidence=z.discriminatedUnion('kind',[Offer,Result]);
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
async function read(c:PoolConnection,eventId:string){
  const [rows]=await c.execute<RowDataPacket[]>('SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE',[eventId]);
  const row=rows[0];if(!row)throw new WorkConflict('native training evidence missing');
  const raw=decode(row.payload_json),e=NativeTrainingEvidence.parse(raw);
  const actor=e.kind==='craft_training_offer'?e:e.receipt;
  if(payloadHash(raw)!==row.payload_hash||e.event_id!==eventId||Number(row.actor_soul_id)!==actor.soul_id||
    Number(row.occurred_at_ms)!==actor.observed_ms)throw new WorkConflict('native training evidence integrity');
  return e;
}
/** Only an authenticated native evidence transport may invoke this recorder.
 * It records observations, never grants spending authority or moves money. */
export class TrainingEvidenceStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
  async record(raw:unknown){
    const e=NativeTrainingEvidence.parse(raw),a=e.kind==='craft_training_offer'?e:e.receipt;
    if(!this.cohort.has(a.soul_id)||(e.kind==='craft_training_result'&&e.event_id!==e.receipt.operation_id))
      throw new WorkConflict('training evidence scope');
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      const n=new NativeSessionStore(this.db,this.cohort,this.now),boot=await n.currentBoot(c);
      const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[a.soul_id]);
      if(mapping.length!==1||Number(mapping[0]!.character_guid)!==a.character_guid)throw new WorkConflict('training body changed');
      const [prior]=await c.execute<RowDataPacket[]>('SELECT payload_hash FROM soul_world_event WHERE event_id=?',[e.event_id]);
      if(prior[0]){
        const saved=await read(c,e.event_id);
        if(payloadHash(saved)!==payloadHash(e))throw new WorkConflict('training event reused');
        await c.commit();return {event_id:e.event_id,duplicate:true,command_authorized:false};
      }
      const actor=await n.currentActor(c,a.soul_id),now=this.now();
      if(boot!==a.boot_id||!actor||actor.boot_id!==boot||actor.generation!==a.generation||actor.character_guid!==a.character_guid||
        now-a.observed_ms>=30000||a.observed_ms>now)throw new WorkConflict('stale training evidence');
      await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,?,?,?,CAST(? AS JSON))',
        [e.event_id,a.soul_id,a.observed_ms,payloadHash(e),JSON.stringify(e)]);
      await c.commit();return {event_id:e.event_id,duplicate:false,command_authorized:false};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
/** Verifies independently recorded native evidence, not fields on a command. */
export function nativeTrainingAuthority(now=Date.now):TrainingAuthority{
  return {
    offer:async(c,i)=>{
      const [rows]=await c.execute<RowDataPacket[]>('SELECT proposal_hash,proposal_json FROM soul_commitment WHERE commitment_id=? FOR SHARE',[i.commitment_id]);
      const row=rows[0];if(!row)throw new WorkConflict('training agreement missing');
      const raw=decode(row.proposal_json),p=ProposalSchema.parse(raw);
      if(payloadHash(raw)!==row.proposal_hash||p.commitment_id!==i.commitment_id||p.terms.kind!=='training')
        throw new WorkConflict('training agreement integrity');
      const e=await read(c,p.source_event_id);
      if(e.kind!=='craft_training_offer')throw new WorkConflict('training offer missing');
      for(const key of ['boot_id','soul_id','character_guid','generation','trainer_guid','spell_id','skill_id','quoted_cost','max_cost','reserve_gold'] as const)
        if(e[key]!==i[key])throw new WorkConflict('native training quote changed');
      const clock=now();
      if(e.observed_ms>i.issued_ms||clock-e.observed_ms>5000||clock<e.observed_ms||
        e.quoted_cost>e.max_cost||e.money_before-e.quoted_cost<e.reserve_gold)
        throw new WorkConflict('native training quote stale or unfunded');
    },
    receipt:async(c,i,r)=>{
      const e=await read(c,i.operation_id);
      if(e.kind!=='craft_training_result'||payloadHash(e.receipt)!==payloadHash(r))
        throw new WorkConflict('native training result mismatch');
    },
  };
}
