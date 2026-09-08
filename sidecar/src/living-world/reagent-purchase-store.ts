import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {ReagentPurchaseIntent,ReagentPurchaseReceipt,validateReagentPurchase} from './reagent-purchase.ts';
import {ProposalSchema} from './commitments.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {payloadHash,WorkConflict} from './actions.ts';
type Intent=z.infer<typeof ReagentPurchaseIntent>;
type Receipt=z.infer<typeof ReagentPurchaseReceipt>;
// No permissive defaults. Adapters must verify native offer/receipt provenance,
// not repeat validation of caller-supplied JSON and call that authentication.
export interface PurchaseAuthority {
  offer(c:PoolConnection,intent:Intent):Promise<void>;
  receipt(c:PoolConnection,intent:Intent,receipt:Receipt):Promise<void>;
}
const Ack=z.object({receipt_id:z.string().uuid(),receipt:ReagentPurchaseReceipt}).strict();
const decode=(value:unknown)=>typeof value==='string'?JSON.parse(value):value;
export class ReagentPurchaseStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private authority:PurchaseAuthority,private now=Date.now){}
  private async tx<T>(fn:(c:PoolConnection)=>Promise<T>){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();const result=await fn(c);await c.commit();return result;}
    catch(error){await c.rollback();throw error;}finally{c.release();}
  }
  private async actor(c:PoolConnection,i:Intent){
    if(!this.cohort.has(i.soul_id))throw new WorkConflict('actor not enrolled');
    const native=new NativeSessionStore(this.db,this.cohort,this.now);
    const boot=await native.currentBoot(c);
    const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[i.soul_id]);
    const actor=await native.currentActor(c,i.soul_id);
    if(boot!==i.boot_id||mapping.length!==1||Number(mapping[0]!.character_guid)!==i.character_guid||
      !actor||actor.boot_id!==boot||actor.character_guid!==i.character_guid||actor.generation!==i.generation)
      throw new WorkConflict('stale reagent_purchase actor');
  }
  private async agreement(c:PoolConnection,i:Intent,state:string,version:number){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    const row=rows[0];if(!row)throw new WorkConflict('unknown reagent_purchase commitment');
    const raw=decode(row.proposal_json),proposal=ProposalSchema.parse(raw);
    if(payloadHash(raw)!==row.proposal_hash||proposal.commitment_id!==i.commitment_id||
      proposal.terms.kind!=='reagent_purchase'||proposal.participants.length!==1||proposal.participants[0]!==i.soul_id||
      proposal.terms.spell_id!==i.spell_id||proposal.terms.item_id!==i.item_id||
      proposal.terms.buy_count!==i.buy_count||proposal.terms.needed_count!==i.needed_count||proposal.terms.max_cost!==i.max_cost||proposal.terms.reserve_gold!==i.reserve_gold||
      Number(row.deadline_ms)!==proposal.deadline_ms||i.expires_ms>proposal.deadline_ms||
      row.state!==state||Number(row.version)!==version)throw new WorkConflict('reagent_purchase terms or revision changed');
    const [participants]=await c.execute<RowDataPacket[]>('SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    if(participants.length!==1||Number(participants[0]!.soul_id)!==i.soul_id||Number(participants[0]!.accepted)!==1||
      Number(participants[0]!.reserved_soul_id)!==i.soul_id)throw new WorkConflict('buyer not reserved');
  }
  private async event(c:PoolConnection,id:string){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment_event WHERE operation_id=?',[id]);
    if(!rows[0])return null;
    const payload=decode(rows[0].payload_json);
    if(payloadHash(payload)!==rows[0].payload_hash)throw new WorkConflict('reagent_purchase journal integrity');
    return {row:rows[0],payload};
  }
  private async journal(c:PoolConnection,id:string,i:Intent,payload:unknown,state:string,version:number){
    await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
      VALUES(?,?,?,CAST(? AS JSON),?,?)`,[id,i.commitment_id,payloadHash(payload),JSON.stringify(payload),state,version]);
  }
  async issue(raw:unknown){
    const i=ReagentPurchaseIntent.parse(raw);
    if(!this.cohort.has(i.soul_id)||i.expected_version>0xfffffffd)throw new WorkConflict('reagent_purchase scope invalid');
    return this.tx(async c=>{
      // Serialize both first dispatch and retries on the durable commitment.
      await c.execute('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
      const payload={kind:'reagent_purchase_dispatch',intent:i};
      const prior=await this.event(c,i.operation_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==i.commitment_id)
          throw new WorkConflict('reagent_purchase identity reused');
        return {intent:i,duplicate:true,command_authorized:false};
      }
      const now=this.now();
      if(now<i.issued_ms||now>=i.expires_ms)throw new WorkConflict('reagent_purchase intent expired');
      await this.actor(c,i);await this.agreement(c,i,'accepted',i.expected_version);
      await this.authority.offer(c,i);
      await c.execute("UPDATE soul_commitment SET state='indeterminate',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[i.commitment_id]);
      await this.journal(c,i.operation_id,i,payload,'indeterminate',i.expected_version+1);
      return {intent:i,duplicate:false,command_authorized:true};
    });
  }
  async settle(raw:unknown){
    const q=Ack.parse(raw),r=q.receipt;
    if(!this.cohort.has(r.soul_id))throw new WorkConflict('actor not enrolled');
    return this.tx(async c=>{
      await c.execute('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[r.commitment_id]);
      const payload={kind:'reagent_purchase_settlement',receipt:r};
      const prior=await this.event(c,q.receipt_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==r.commitment_id)
          throw new WorkConflict('reagent_purchase receipt identity reused');
        return {state:'fulfilled' as const,duplicate:true,command_authorized:false};
      }
      const dispatch=await this.event(c,r.operation_id);
      if(dispatch?.payload?.kind!=='reagent_purchase_dispatch'||dispatch.row.commitment_id!==r.commitment_id)
        throw new WorkConflict('reagent_purchase dispatch missing');
      const i=ReagentPurchaseIntent.parse(dispatch.payload.intent);
      if(!validateReagentPurchase(i,r,this.now()).acknowledged)throw new WorkConflict('reagent_purchase evidence unresolved');
      await this.actor(c,i);await this.agreement(c,i,'indeterminate',i.expected_version+1);
      await this.authority.receipt(c,i,r);
      await c.execute("UPDATE soul_commitment SET state='fulfilled',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[i.commitment_id]);
      await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[i.commitment_id]);
      await this.journal(c,q.receipt_id,i,payload,'fulfilled',i.expected_version+2);
      return {state:'fulfilled' as const,duplicate:false,command_authorized:false};
    });
  }
}
