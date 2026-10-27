import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {ReagentPurchaseReceipt} from './reagent-purchase.ts';
import type {PurchaseAuthority} from './reagent-purchase-store.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {ProposalSchema,type CommitmentAuthority} from './commitments.ts';
import {ProfessionPreferenceSchema} from './profession-preferences.ts';
import {ProfessionSnapshotSchema} from './profession-jobs.ts';
import {ItemDemandStore} from './item-demand.ts';
import {payloadHash,WorkConflict} from './actions.ts';
const id=z.number().int().positive().max(0xffffffff),money=z.number().int().nonnegative().max(2147483647);
const Offer=z.object({kind:z.literal('reagent_purchase_offer'),event_id:z.string().uuid(),commitment_id:z.string().uuid(),
  decision:z.literal('buy_reagent'),boot_id:z.string().uuid(),soul_id:id,character_guid:id,
  generation:z.number().int().nonnegative().safe(),vendor_guid:id,vendor_slot:z.number().int().min(0).max(4095),
  spell_id:id,item_id:id,buy_count:z.number().int().min(1).max(20),needed_count:z.number().int().min(1).max(100000),
  owned_before:z.number().int().min(0).max(100000),observed_ms:z.number().int().positive().safe(),
  quoted_cost:money,money_before:money,max_cost:money,reserve_gold:money,attempted:z.literal(false),
  recipe:ProfessionSnapshotSchema.shape.recipes.element,skill_rank:z.number().int().min(1).max(450),
  demand_id:z.string().uuid(),demand_version:z.number().int().positive().safe()}).strict();
const Result=z.object({kind:z.literal('reagent_purchase_result'),event_id:z.string().uuid(),receipt:ReagentPurchaseReceipt}).strict();
export const NativePurchaseEvidence=z.discriminatedUnion('kind',[Offer,Result]);
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
async function preference(c:PoolConnection,soul:number,skill:number){
  const [rows]=await c.execute<RowDataPacket[]>('SELECT skills_json FROM soul_profession_preference WHERE soul_id=? FOR SHARE',[soul]);
  if(!rows[0]||!ProfessionPreferenceSchema.shape.preferred_skills.parse(decode(rows[0].skills_json)).includes(skill))
    throw new WorkConflict('purchase not preferred');
}
async function read(c:PoolConnection,eventId:string){
  const [rows]=await c.execute<RowDataPacket[]>('SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE',[eventId]);
  const row=rows[0];if(!row)throw new WorkConflict('native purchase evidence missing');
  const raw=decode(row.payload_json),e=NativePurchaseEvidence.parse(raw);
  const actor=e.kind==='reagent_purchase_offer'?e:e.receipt;
  if(payloadHash(raw)!==row.payload_hash||e.event_id!==eventId||Number(row.actor_soul_id)!==actor.soul_id||
    Number(row.occurred_at_ms)!==actor.observed_ms)throw new WorkConflict('native purchase evidence integrity');
  return e;
}
/** Only an authenticated native evidence transport may invoke this recorder.
 * It records observations, never grants spending authority or moves money. */
export class PurchaseEvidenceStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
  async record(raw:unknown){
    const e=NativePurchaseEvidence.parse(raw),a=e.kind==='reagent_purchase_offer'?e:e.receipt;
    if(!this.cohort.has(a.soul_id)||(e.kind==='reagent_purchase_result'&&e.event_id!==e.receipt.operation_id))
      throw new WorkConflict('purchase evidence scope');
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      const n=new NativeSessionStore(this.db,this.cohort,this.now),boot=await n.currentBoot(c);
      const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[a.soul_id]);
      if(mapping.length!==1||Number(mapping[0]!.character_guid)!==a.character_guid)throw new WorkConflict('purchase body changed');
      const [prior]=await c.execute<RowDataPacket[]>('SELECT payload_hash FROM soul_world_event WHERE event_id=?',[e.event_id]);
      if(prior[0]){
        const saved=await read(c,e.event_id);
        if(payloadHash(saved)!==payloadHash(e))throw new WorkConflict('purchase event reused');
        await c.commit();return {event_id:e.event_id,duplicate:true,command_authorized:false};
      }
      const actor=await n.currentActor(c,a.soul_id),now=this.now();
      if(boot!==a.boot_id||!actor||actor.boot_id!==boot||actor.generation!==a.generation||actor.character_guid!==a.character_guid||
        now-a.observed_ms>=30000||a.observed_ms>now)throw new WorkConflict('stale purchase evidence');
      await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,?,?,?,CAST(? AS JSON))',
        [e.event_id,a.soul_id,a.observed_ms,payloadHash(e),JSON.stringify(e)]);
      await c.commit();return {event_id:e.event_id,duplicate:false,command_authorized:false};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
/** Revalidate actual recipe need and current output demand before consent/spending. */
async function offered(c:PoolConnection,e:z.infer<typeof Offer>,db:Pool,cohort:ReadonlySet<number>,now:()=>number){
  const recipe=e.recipe,inputs=recipe.reagents.filter(r=>r.item_id===e.item_id);
  if(recipe.spell_id!==e.spell_id||e.skill_rank<recipe.required_rank||inputs.length!==1||
    new Set(recipe.reagents.map(r=>r.item_id)).size!==recipe.reagents.length||
    inputs[0]!.count!==e.needed_count||e.owned_before+e.buy_count>e.needed_count||
    now()<e.observed_ms||now()-e.observed_ms>5000||e.quoted_cost>e.max_cost||
    e.money_before-e.quoted_cost<e.reserve_gold)throw new WorkConflict('purchase quote not current or needed');
  await preference(c,e.soul_id,recipe.skill_id);
  const demand=await new ItemDemandStore(db,cohort,now).current(c,e.boot_id);
  if(!demand.some(d=>d.demand_id===e.demand_id&&d.version===e.demand_version&&
    d.item_id===recipe.output.item_id&&d.remaining>=recipe.output.count))
    throw new WorkConflict('purchase output demand changed');
}
export function nativePurchaseAuthority(db:Pool,cohort:ReadonlySet<number>,now=Date.now):PurchaseAuthority{
  return {
    offer:async(c,i)=>{
      const [rows]=await c.execute<RowDataPacket[]>('SELECT proposal_hash,proposal_json FROM soul_commitment WHERE commitment_id=? FOR SHARE',[i.commitment_id]);
      const row=rows[0];if(!row)throw new WorkConflict('purchase agreement missing');
      const raw=decode(row.proposal_json),p=ProposalSchema.parse(raw);
      if(payloadHash(raw)!==row.proposal_hash||p.commitment_id!==i.commitment_id||p.terms.kind!=='reagent_purchase')
        throw new WorkConflict('purchase agreement integrity');
      const e=await read(c,p.source_event_id);
      if(e.kind!=='reagent_purchase_offer'||e.commitment_id!==i.commitment_id)throw new WorkConflict('purchase offer missing');
      for(const key of ['boot_id','soul_id','character_guid','generation','vendor_guid','vendor_slot','spell_id','item_id',
        'quoted_cost','max_cost','reserve_gold','buy_count','needed_count','owned_before'] as const)
        if(e[key]!==i[key])throw new WorkConflict('native purchase quote changed');
      if(e.observed_ms>i.issued_ms)throw new WorkConflict('purchase quote newer than intent');
      await offered(c,e,db,cohort,now);
    },
    receipt:async(c,i,r)=>{
      const e=await read(c,i.operation_id);
      if(e.kind!=='reagent_purchase_result'||payloadHash(e.receipt)!==payloadHash(r))
        throw new WorkConflict('native purchase result mismatch');
    },
  };
}
export function purchaseCommitmentAuthority(db:Pool,cohort:ReadonlySet<number>,trialId:string,now=Date.now):CommitmentAuthority{
  return async(c,p,op)=>{
    if(p.commitment_id!==trialId||p.terms.kind!=='reagent_purchase'||p.participants.length!==1||!cohort.has(p.participants[0]!))
      throw new WorkConflict('purchase proposal outside trial');
    if(op&&(op.action!=='accept'||op.actor_soul_id!==p.participants[0]||op.evidence_id!==p.source_event_id))
      throw new WorkConflict('unsupported purchase transition');
    const e=await read(c,p.source_event_id);
    if(e.kind!=='reagent_purchase_offer'||e.commitment_id!==p.commitment_id||e.soul_id!==p.participants[0]||
      e.spell_id!==p.terms.spell_id||e.item_id!==p.terms.item_id||e.buy_count!==p.terms.buy_count||
      e.needed_count!==p.terms.needed_count||e.max_cost!==p.terms.max_cost||e.reserve_gold!==p.terms.reserve_gold||
      p.deadline_ms<=now()||p.deadline_ms>e.observed_ms+30000)throw new WorkConflict('purchase consent not current');
    const n=new NativeSessionStore(db,cohort,now),boot=await n.currentBoot(c);
    const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[e.soul_id]);
    const a=await n.currentActor(c,e.soul_id);
    if(e.boot_id!==boot||!a||a.boot_id!==boot||a.generation!==e.generation||a.character_guid!==e.character_guid||
      mapping.length!==1||Number(mapping[0]!.character_guid)!==e.character_guid)throw new WorkConflict('purchase buyer changed');
    await offered(c,e,db,cohort,now);
  };
}
