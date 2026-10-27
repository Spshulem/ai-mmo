import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {MaterialTradeTerms,MaterialTradeReceipt} from './material-trade.ts';
import type {MaterialTradeAuthority} from './material-trade-store.ts';
import {OperationSchema,type CommitmentAuthority} from './commitments.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {payloadHash,WorkConflict} from './actions.ts';
const id=z.number().int().positive().max(0xffffffff),time=z.number().int().positive().safe();
const amount=z.number().int().nonnegative().max(100000),money=z.number().int().nonnegative().max(2147483647);
const Offer=z.object({kind:z.literal('material_trade_offer'),event_id:z.string().uuid(),commitment_id:z.string().uuid(),
 decision:z.literal('trade'),role:z.enum(['supplier','recipient']),boot_id:z.string().uuid(),soul_id:id,character_guid:id,
 generation:z.number().int().nonnegative().safe(),observed_ms:time,terms:MaterialTradeTerms,
 // Each observation exposes only the observing actor's own holdings. The
 // recipient cannot attest to supplier ownership, nor vice versa.
 own_item_count:amount,own_money:money,offered_stack_count:amount,
 peer_character_guid:id,peer_generation:z.number().int().nonnegative().safe(),
 peer_nearby:z.literal(true),can_trade:z.literal(true),attempted:z.literal(false)}).strict();
const Result=z.object({kind:z.literal('material_trade_result'),event_id:z.string().uuid(),receipt:MaterialTradeReceipt}).strict();
export const NativeMaterialTradeEvidence=z.discriminatedUnion('kind',[Offer,Result]);
type OfferEvidence=z.infer<typeof Offer>;
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
async function read(c:PoolConnection,id:string){
 const [rows]=await c.execute<RowDataPacket[]>('SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json FROM soul_world_event WHERE event_id=? FOR SHARE',[id]);
 if(rows.length!==1)throw new WorkConflict('native trade evidence missing');
 const row=rows[0]!,raw=decode(row.payload_json),e=NativeMaterialTradeEvidence.parse(raw);
 const soul=e.kind==='material_trade_offer'?e.soul_id:e.receipt.supplier.soul_id;
 const observed=e.kind==='material_trade_offer'?e.observed_ms:e.receipt.observed_ms;
 if(payloadHash(raw)!==row.payload_hash||e.event_id!==id||Number(row.actor_soul_id)!==soul||Number(row.occurred_at_ms)!==observed)
  throw new WorkConflict('native trade evidence integrity');
 return e;
}
export function validateTradeConsent(raw:unknown,now=Date.now()){
 const e=Offer.parse(raw),t=e.terms;
 if(!Number.isSafeInteger(now)||now<e.observed_ms||now-e.observed_ms>5000||t.supplier_soul_id===t.recipient_soul_id
   ||e.character_guid===e.peer_character_guid||e.soul_id!==(e.role==='supplier'?t.supplier_soul_id:t.recipient_soul_id))
  throw new WorkConflict('trade consent stale or role changed');
 if(e.role==='supplier'?(e.offered_stack_count!==t.count||e.own_item_count<t.count+t.supplier_reserve
   ||e.own_money>2147483647-t.price_copper):(e.offered_stack_count!==0||e.own_money<t.price_copper+t.recipient_gold_reserve))
  throw new WorkConflict('trade consent unfunded');
 return e;
}
async function current(db:Pool,c:PoolConnection,cohort:ReadonlySet<number>,e:OfferEvidence,now:()=>number){
 const native=new NativeSessionStore(db,cohort,now),boot=await native.currentBoot(c);
 const actors=[{soul_id:e.soul_id,character_guid:e.character_guid,generation:e.generation},
  {soul_id:e.role==='supplier'?e.terms.recipient_soul_id:e.terms.supplier_soul_id,
   character_guid:e.peer_character_guid,generation:e.peer_generation}].sort((a,b)=>a.soul_id-b.soul_id);
 for(const a of actors){
  const actor=await native.currentActor(c,a.soul_id);
  const [rows]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[a.soul_id]);
  if(!cohort.has(a.soul_id)||boot!==e.boot_id||!actor||actor.boot_id!==boot||actor.character_guid!==a.character_guid
   ||actor.generation!==a.generation||rows.length!==1||Number(rows[0]!.character_guid)!==a.character_guid)
   throw new WorkConflict('trade actor changed');
 }
}
/** Only authenticated native transport may call record. This is not an LLM
 * tool, and recording a decision never authorizes inventory mutation. */
export class MaterialTradeEvidenceStore {
 constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
 async record(raw:unknown){
  const e=NativeMaterialTradeEvidence.parse(raw);
  const a=e.kind==='material_trade_offer'?e:{...e.receipt.supplier,boot_id:e.receipt.boot_id,observed_ms:e.receipt.observed_ms};
  if(!this.cohort.has(a.soul_id)||(e.kind==='material_trade_result'&&e.event_id!==e.receipt.operation_id))
   throw new WorkConflict('trade evidence scope');
  const c=await this.db.getConnection();
  try{
   await c.beginTransaction();
   // Stable actor lock serializes duplicate native event insertion.
   const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[a.soul_id]);
   if(mapping.length!==1||Number(mapping[0]!.character_guid)!==a.character_guid)throw new WorkConflict('trade body changed');
   const [prior]=await c.execute<RowDataPacket[]>('SELECT payload_hash FROM soul_world_event WHERE event_id=?',[e.event_id]);
   if(prior[0]){
    if(payloadHash(await read(c,e.event_id))!==payloadHash(e))throw new WorkConflict('trade event reused');
    await c.commit();return {duplicate:true,command_authorized:false};
   }
   if(e.kind==='material_trade_offer'){
    validateTradeConsent(e,this.now());await current(this.db,c,this.cohort,e,this.now);
   }else{
    const native=new NativeSessionStore(this.db,this.cohort,this.now),boot=await native.currentBoot(c),now=this.now();
    if(!Number.isSafeInteger(now)||now<a.observed_ms||now-a.observed_ms>5000||boot!==a.boot_id)throw new WorkConflict('stale trade result');
    for(const actor of [e.receipt.supplier,e.receipt.recipient]){
     const session=await native.currentActor(c,actor.soul_id);
     const [m]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[actor.soul_id]);
     if(!session||session.boot_id!==boot||session.character_guid!==actor.character_guid||session.generation!==actor.generation
      ||m.length!==1||Number(m[0]!.character_guid)!==actor.character_guid)throw new WorkConflict('trade result actor changed');
    }
   }
   await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json) VALUES(?,?,?,?,CAST(? AS JSON))',
    [e.event_id,a.soul_id,a.observed_ms,payloadHash(e),JSON.stringify(e)]);
   await c.commit();return {duplicate:false,command_authorized:false};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
 }
}
export function materialTradeCommitmentAuthority(db:Pool,cohort:ReadonlySet<number>,trialId:string,now=Date.now):CommitmentAuthority{
 return async(c,p,op)=>{
  if(p.commitment_id!==trialId||p.terms.kind!=='material_trade'||p.participants.some(s=>!cohort.has(s)))
   throw new WorkConflict('trade outside configured trial');
  if(op&&op.action!=='accept')throw new WorkConflict('unsupported trade transition');
  const source=await read(c,p.source_event_id);
  if(source.kind!=='material_trade_offer'||source.role!=='supplier'||source.commitment_id!==p.commitment_id
   ||payloadHash(source.terms)!==payloadHash(p.terms))throw new WorkConflict('trade source changed');
  const e=op?await read(c,op.evidence_id):source;
  if(e.kind!=='material_trade_offer'||e.commitment_id!==p.commitment_id||payloadHash(e.terms)!==payloadHash(p.terms)
   ||(op&&e.soul_id!==op.actor_soul_id)||p.deadline_ms<=now()||p.deadline_ms>source.observed_ms+30000)
   throw new WorkConflict('trade consent changed');
  validateTradeConsent(source,now());validateTradeConsent(e,now());await current(db,c,cohort,e,now);
 };
}
// A mandatory separate verifier must observe the core's persisted transaction.
// A recorded result or successful handler return alone cannot fulfill a trade.
export function nativeMaterialTradeAuthority(verifyPersisted:MaterialTradeAuthority['receipt'],now=Date.now):MaterialTradeAuthority{
 return {
  offer:async(c,i)=>{
   const [rows]=await c.execute<RowDataPacket[]>('SELECT payload_hash,payload_json FROM soul_commitment_event WHERE commitment_id=?',[i.commitment_id]);
   const consents=new Map<number,OfferEvidence>();
   for(const row of rows){
    const raw=decode(row.payload_json);
    if(payloadHash(raw)!==row.payload_hash)throw new WorkConflict('trade acceptance journal integrity');
    const op=OperationSchema.safeParse(raw);
    if(!op.success||op.data.action!=='accept')continue;
    if(op.data.commitment_id!==i.commitment_id)throw new WorkConflict('trade acceptance identity changed');
    const e=await read(c,op.data.evidence_id);
    if(e.kind!=='material_trade_offer'||e.commitment_id!==i.commitment_id||e.soul_id!==op.data.actor_soul_id
     ||payloadHash(e.terms)!==payloadHash(i.terms)||e.observed_ms>i.issued_ms)throw new WorkConflict('trade consent changed');
    validateTradeConsent(e,now());
    const a=i[e.role],peer=i[e.role==='supplier'?'recipient':'supplier'];
    if(e.boot_id!==i.boot_id||e.soul_id!==a.soul_id||e.character_guid!==a.character_guid||e.generation!==a.generation
     ||e.peer_character_guid!==peer.character_guid||e.peer_generation!==peer.generation)throw new WorkConflict('trade consent identity changed');
    consents.set(e.soul_id,e);
   }
   if(consents.size!==2||!consents.has(i.supplier.soul_id)||!consents.has(i.recipient.soul_id))throw new WorkConflict('bilateral trade consent missing');
   const [demand]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_item_demand WHERE demand_id=? FOR SHARE',[i.terms.demand_id]);
   const d=demand[0],nowMs=now();
   if(!d||Number(d.soul_id)!==i.recipient.soul_id||Number(d.item_id)!==i.terms.item_id||Number(d.version)!==i.terms.demand_version
    ||Number(d.remaining)<i.terms.count||d.boot_id!==i.boot_id||Number(d.character_guid)!==i.recipient.character_guid
    ||Number(d.generation)!==i.recipient.generation||Number(d.observed_ms)>nowMs||nowMs-Number(d.observed_ms)>=30000
    ||Number(d.expires_ms)<=nowMs)throw new WorkConflict('trade demand changed');
  },
  receipt:async(c,i,r)=>{
   const e=await read(c,i.operation_id);
   if(e.kind!=='material_trade_result'||payloadHash(e.receipt)!==payloadHash(r))throw new WorkConflict('native trade result mismatch');
   await verifyPersisted(c,i,r);
  },
 };
}
