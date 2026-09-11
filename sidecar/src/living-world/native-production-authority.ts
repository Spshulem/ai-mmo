import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {CraftProductionTerms,CraftProductionReceipt} from './craft-production.ts';
import type {ProductionAuthority} from './craft-production-store.ts';
import {ProposalSchema,type CommitmentAuthority} from './commitments.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {ProfessionPreferenceSchema} from './profession-preferences.ts';
import {payloadHash,WorkConflict} from './actions.ts';
export const productionRejectionCodes=['evidence_missing','evidence_integrity','profession_not_preferred',
 'offer_stale_or_unfunded','evidence_scope','body_changed','event_reused','stale_evidence',
 'agreement_missing','agreement_integrity','consent_changed','offer_identity_changed',
 'offer_after_dispatch','result_mismatch','proposal_outside_trial','unsupported_transition','actor_changed'] as const;
export type ProductionRejectionCode=typeof productionRejectionCodes[number];
/** Bounded native-production rejection. Its code is safe to return to the
 * authenticated game bridge; the underlying database and actor detail is not. */
export class ProductionRejection extends WorkConflict{
 constructor(readonly code:ProductionRejectionCode){super('native production authority rejected');this.name='ProductionRejection';}
}
const id=z.number().int().positive().max(0xffffffff),time=z.number().int().positive().safe();
const Offer=z.object({kind:z.literal('craft_production_offer'),event_id:z.string().uuid(),commitment_id:z.string().uuid(),
  decision:z.literal('craft'),boot_id:z.string().uuid(),soul_id:id,character_guid:id,
  generation:z.number().int().nonnegative().safe(),observed_ms:time,terms:CraftProductionTerms,
  known_recipe:z.literal(true),skill_rank:z.number().int().min(1).max(450),required_rank:z.number().int().min(1).max(450),
  inventory:z.array(z.object({item_id:id,count:z.number().int().nonnegative().max(100000)}).strict()).min(1).max(8),
  attempted:z.literal(false)}).strict();
const Result=z.object({kind:z.literal('craft_production_result'),event_id:z.string().uuid(),receipt:CraftProductionReceipt}).strict();
export const NativeProductionEvidence=z.discriminatedUnion('kind',[Offer,Result]);
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
async function read(c:PoolConnection,id:string){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE',[id]);
 if(rows.length!==1)throw new ProductionRejection('evidence_missing');
 const row=rows[0]!,raw=decode(row.payload_json),e=NativeProductionEvidence.parse(raw),a=e.kind==='craft_production_offer'?e:e.receipt;
 if(payloadHash(raw)!==row.payload_hash||e.event_id!==id||Number(row.actor_soul_id)!==a.soul_id||Number(row.occurred_at_ms)!==a.observed_ms)
  throw new ProductionRejection('evidence_integrity');
 return e;
}
async function preference(c:PoolConnection,soul:number,skill:number){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT skills_json FROM soul_profession_preference WHERE soul_id=? FOR SHARE',[soul]);
 if(rows.length!==1||!ProfessionPreferenceSchema.shape.preferred_skills.parse(decode(rows[0]!.skills_json)).includes(skill))
  throw new ProductionRejection('profession_not_preferred');
}
function funded(e:z.infer<typeof Offer>,now:number){
 if(!Number.isSafeInteger(now)||now<e.observed_ms||now-e.observed_ms>5000||e.skill_rank<e.required_rank
  ||e.inventory.length!==e.terms.inputs.length||new Set(e.inventory.map(v=>v.item_id)).size!==e.inventory.length
  ||new Set(e.terms.inputs.map(v=>v.item_id)).size!==e.terms.inputs.length
  ||e.terms.inputs.some(v=>v.item_id===e.terms.output.item_id||
    (e.inventory.find(stock=>stock.item_id===v.item_id)?.count??-1)<v.count+v.reserve))
  throw new ProductionRejection('offer_stale_or_unfunded');
}
/** Invoke only behind authenticated native transport; this records observations,
 * never casts or authorizes commands. Independent journal provenance is checked
 * again at proposal, dispatch and settlement, not trusted from caller booleans. */
export class ProductionEvidenceStore {
 constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
 async record(raw:unknown){
  const e=NativeProductionEvidence.parse(raw),a=e.kind==='craft_production_offer'?e:e.receipt;
  if(!this.cohort.has(a.soul_id)||(e.kind==='craft_production_result'&&e.event_id!==e.receipt.operation_id))
   throw new ProductionRejection('evidence_scope');
  const c=await this.db.getConnection();
  try{
   await c.beginTransaction();
   const n=new NativeSessionStore(this.db,this.cohort,this.now),boot=await n.currentBoot(c);
   const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[a.soul_id]);
   if(mapping.length!==1||Number(mapping[0]!.character_guid)!==a.character_guid)throw new ProductionRejection('body_changed');
   const [prior]=await c.execute<RowDataPacket[]>('SELECT payload_hash FROM soul_world_event WHERE event_id=?',[e.event_id]);
   if(prior[0]){
    if(payloadHash(await read(c,e.event_id))!==payloadHash(e))throw new ProductionRejection('event_reused');
    await c.commit();return {duplicate:true,command_authorized:false};
   }
   const actor=await n.currentActor(c,a.soul_id),now=this.now();
   if(a.boot_id!==boot||!actor||actor.boot_id!==boot||actor.generation!==a.generation||actor.character_guid!==a.character_guid
     ||now-a.observed_ms>=30000||a.observed_ms>now)throw new ProductionRejection('stale_evidence');
   await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,?,?,?,CAST(? AS JSON))',
    [e.event_id,a.soul_id,a.observed_ms,payloadHash(e),JSON.stringify(e)]);
   await c.commit();return {duplicate:false,command_authorized:false};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
 }
}
export function nativeProductionAuthority(now=Date.now):ProductionAuthority{
 return {
  offer:async(c,i)=>{
   const [rows]=await c.execute<RowDataPacket[]>('SELECT proposal_hash,proposal_json FROM soul_commitment WHERE commitment_id=? FOR SHARE',[i.commitment_id]);
   if(rows.length!==1)throw new ProductionRejection('agreement_missing');
   const raw=decode(rows[0]!.proposal_json),p=ProposalSchema.parse(raw);
   if(payloadHash(raw)!==rows[0]!.proposal_hash||p.commitment_id!==i.commitment_id||p.terms.kind!=='craft_production')
    throw new ProductionRejection('agreement_integrity');
   const e=await read(c,p.source_event_id);
   if(e.kind!=='craft_production_offer'||e.commitment_id!==i.commitment_id||payloadHash(e.terms)!==payloadHash(p.terms))
    throw new ProductionRejection('consent_changed');
   for(const key of ['boot_id','soul_id','character_guid','generation'] as const)
    if(e[key]!==i[key])throw new ProductionRejection('offer_identity_changed');
   if(e.observed_ms>i.issued_ms)throw new ProductionRejection('offer_after_dispatch');
   funded(e,now());await preference(c,i.soul_id,i.skill_id);
  },
  receipt:async(c,i,r)=>{
   const e=await read(c,i.operation_id);
   if(e.kind!=='craft_production_result'||payloadHash(e.receipt)!==payloadHash(r))throw new ProductionRejection('result_mismatch');
  },
 };
}
export function productionCommitmentAuthority(db:Pool,cohort:ReadonlySet<number>,trialId:string,now=Date.now):CommitmentAuthority{
 return async(c,p,op)=>{
  if(p.commitment_id!==trialId||p.terms.kind!=='craft_production'||p.participants.length!==1||!cohort.has(p.participants[0]!))
   throw new ProductionRejection('proposal_outside_trial');
  if(op&&(op.action!=='accept'||op.actor_soul_id!==p.participants[0]||op.evidence_id!==p.source_event_id))
   throw new ProductionRejection('unsupported_transition');
  const e=await read(c,p.source_event_id);
  if(e.kind!=='craft_production_offer'||e.commitment_id!==p.commitment_id||e.soul_id!==p.participants[0]
    ||payloadHash(e.terms)!==payloadHash(p.terms)||p.deadline_ms<=now()||p.deadline_ms>e.observed_ms+30000)
   throw new ProductionRejection('consent_changed');
  funded(e,now());await preference(c,e.soul_id,e.terms.skill_id);
  const n=new NativeSessionStore(db,cohort,now),boot=await n.currentBoot(c),actor=await n.currentActor(c,e.soul_id);
  const [m]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[e.soul_id]);
  if(boot!==e.boot_id||!actor||actor.boot_id!==boot||actor.generation!==e.generation||actor.character_guid!==e.character_guid
    ||m.length!==1||Number(m[0]!.character_guid)!==e.character_guid)throw new ProductionRejection('actor_changed');
 };
}
