import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {MaterialTradeIntent,MaterialTradeReceipt,validateMaterialTrade} from './material-trade.ts';
import {ProposalSchema} from './commitments.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {bindCraftDelivery,recordCraftDelivery} from './craft-delivery.ts';
type Intent=z.infer<typeof MaterialTradeIntent>;
type Receipt=z.infer<typeof MaterialTradeReceipt>;
export interface MaterialTradeAuthority {
  /** Verify independently recorded consent from BOTH actors, exact full-stack
   * custody, live demand revision and reserves. Must not perform native I/O. */
  offer(c:PoolConnection,intent:Intent):Promise<void>;
  /** Verify native completion AND persisted custody/payment, not handler return.
   * Must not perform native I/O or infer earning from inventory deltas. */
  receipt(c:PoolConnection,intent:Intent,receipt:Receipt):Promise<void>;
}
const Ack=z.object({receipt_id:z.string().uuid(),receipt:MaterialTradeReceipt}).strict();
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
/** Durable one-shot dispatch boundary. No transport is enabled by this store. */
export class MaterialTradeStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private authority:MaterialTradeAuthority,private now=Date.now){}
  private async tx<T>(fn:(c:PoolConnection)=>Promise<T>){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();const result=await fn(c);await c.commit();return result;}
    catch(e){await c.rollback();throw e;}finally{c.release();}
  }
  private async actors(c:PoolConnection,i:Intent){
    const native=new NativeSessionStore(this.db,this.cohort,this.now),boot=await native.currentBoot(c);
    for(const a of [i.supplier,i.recipient].sort((a,b)=>a.soul_id-b.soul_id)){
      const actor=await native.currentActor(c,a.soul_id);
      const [rows]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[a.soul_id]);
      if(!this.cohort.has(a.soul_id)||boot!==i.boot_id||!actor||actor.boot_id!==boot||actor.character_guid!==a.character_guid
        ||actor.generation!==a.generation||rows.length!==1||Number(rows[0]!.character_guid)!==a.character_guid)
        throw new WorkConflict('stale trade actor');
    }
  }
  private async agreement(c:PoolConnection,i:Intent,state:string,version:number){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    const row=rows[0];if(!row)throw new WorkConflict('unknown trade commitment');
    const raw=decode(row.proposal_json),p=ProposalSchema.parse(raw);
    if(payloadHash(raw)!==row.proposal_hash||p.commitment_id!==i.commitment_id||p.terms.kind!=='material_trade'
      ||payloadHash(p.terms)!==payloadHash(i.terms)||Number(row.deadline_ms)!==p.deadline_ms
      ||i.expires_ms>p.deadline_ms||row.state!==state||Number(row.version)!==version)
      throw new WorkConflict('trade terms or revision changed');
    const [members]=await c.execute<RowDataPacket[]>('SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    if(members.length!==2||[i.supplier,i.recipient].some(a=>!members.some(m=>Number(m.soul_id)===a.soul_id
      &&Number(m.accepted)===1&&Number(m.reserved_soul_id)===a.soul_id)))throw new WorkConflict('both traders must be reserved');
  }
  private async event(c:PoolConnection,id:string){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment_event WHERE operation_id=?',[id]);
    if(!rows[0])return null;
    const payload=decode(rows[0].payload_json);
    if(payloadHash(payload)!==rows[0].payload_hash)throw new WorkConflict('trade journal integrity');
    return {row:rows[0],payload};
  }
  private async journal(c:PoolConnection,id:string,i:Intent,payload:unknown,state:string,version:number){
    await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
      VALUES(?,?,?,CAST(? AS JSON),?,?)`,[id,i.commitment_id,payloadHash(payload),JSON.stringify(payload),state,version]);
  }
  async issue(raw:unknown){
    const i=MaterialTradeIntent.parse(raw);
    if(!this.cohort.has(i.supplier.soul_id)||!this.cohort.has(i.recipient.soul_id)||i.expected_version>0xfffffffd)
      throw new WorkConflict('trade scope invalid');
    return this.tx(async c=>{
      await c.execute('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
      const payload={kind:'material_trade_dispatch',intent:i},prior=await this.event(c,i.operation_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==i.commitment_id
          ||prior.row.resulting_state!=='indeterminate'||Number(prior.row.resulting_version)!==i.expected_version+1)
          throw new WorkConflict('trade dispatch identity reused');
        return {intent:i,duplicate:true,command_authorized:false};
      }
      const now=this.now();
      if(!Number.isSafeInteger(now)||now<i.issued_ms||now>=i.expires_ms)throw new WorkConflict('trade intent expired');
      await this.actors(c,i);await this.agreement(c,i,'accepted',i.expected_version);await this.authority.offer(c,i);
      await bindCraftDelivery(c,i);
      await c.execute("UPDATE soul_commitment SET state='indeterminate',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[i.commitment_id]);
      await this.journal(c,i.operation_id,i,payload,'indeterminate',i.expected_version+1);
      return {intent:i,duplicate:false,command_authorized:true};
    });
  }
  async settle(raw:unknown){
    const q=Ack.parse(raw),r=q.receipt;
    if(!this.cohort.has(r.supplier.soul_id)||!this.cohort.has(r.recipient.soul_id))throw new WorkConflict('trade actor not enrolled');
    return this.tx(async c=>{
      await c.execute('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[r.commitment_id]);
      const payload={kind:'material_trade_settlement',receipt:r},prior=await this.event(c,q.receipt_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==r.commitment_id
          ||prior.row.resulting_state!=='fulfilled'||Number(prior.row.resulting_version)!==r.expected_version+2)
          throw new WorkConflict('trade receipt identity reused');
        return {state:'fulfilled' as const,duplicate:true,command_authorized:false,completion_certified:false};
      }
      const dispatch=await this.event(c,r.operation_id);
      if(dispatch?.payload?.kind!=='material_trade_dispatch'||dispatch.row.commitment_id!==r.commitment_id
        ||dispatch.row.resulting_state!=='indeterminate'||Number(dispatch.row.resulting_version)!==r.expected_version+1)
        throw new WorkConflict('trade dispatch missing');
      const i=MaterialTradeIntent.parse(dispatch.payload.intent);
      if(!validateMaterialTrade(i,r,this.now()).acknowledged)throw new WorkConflict('trade evidence unresolved');
      await this.actors(c,i);await this.agreement(c,i,'indeterminate',i.expected_version+1);await this.authority.receipt(c,i,r);
      await recordCraftDelivery(c,i,r,this.now());
      await c.execute("UPDATE soul_commitment SET state='fulfilled',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[i.commitment_id]);
      await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[i.commitment_id]);
      await this.journal(c,q.receipt_id,i,payload,'fulfilled',i.expected_version+2);
      return {state:'fulfilled' as const,duplicate:false,command_authorized:false,completion_certified:false};
    });
  }
}
