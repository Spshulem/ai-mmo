import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {CraftProductionIntent,CraftProductionReceipt,validateCraftProduction} from './craft-production.ts';
import {ProposalSchema} from './commitments.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {payloadHash,WorkConflict} from './actions.ts';
import {reserveCraftDemand,recordCraftProduction} from './craft-demand.ts';
type Intent=z.infer<typeof CraftProductionIntent>;
type Receipt=z.infer<typeof CraftProductionReceipt>;
export interface ProductionAuthority {
  // Must verify native consent, recipe and inventory in the same transaction
  // as the store-owned demand reservation. No permissive defaults.
  offer(c:PoolConnection,intent:Intent):Promise<void>;
  // Must match independently authenticated native evidence to the dispatch and
  // validate actual casting. Output is not delivery or earned proof.
  receipt(c:PoolConnection,intent:Intent,receipt:Receipt):Promise<void>;
}
const Ack=z.object({receipt_id:z.string().uuid(),receipt:CraftProductionReceipt}).strict();
const decode=(v:unknown)=>typeof v==='string'?JSON.parse(v):v;
export class CraftProductionStore {
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private authority:ProductionAuthority,private now=Date.now){}
  private async tx<T>(fn:(c:PoolConnection)=>Promise<T>){
    const c=await this.db.getConnection();
    try{await c.beginTransaction();const result=await fn(c);await c.commit();return result;}
    catch(e){await c.rollback();throw e;}finally{c.release();}
  }
  private async actor(c:PoolConnection,i:Intent){
    const native=new NativeSessionStore(this.db,this.cohort,this.now);
    const boot=await native.currentBoot(c),actor=await native.currentActor(c,i.soul_id);
    const [rows]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE',[i.soul_id]);
    if(!this.cohort.has(i.soul_id)||boot!==i.boot_id||!actor||actor.boot_id!==boot||actor.character_guid!==i.character_guid
      ||actor.generation!==i.generation||rows.length!==1||Number(rows[0]!.character_guid)!==i.character_guid)
      throw new WorkConflict('stale crafting actor');
  }
  private async agreement(c:PoolConnection,i:Intent,state:string,version:number){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    const row=rows[0];if(!row)throw new WorkConflict('unknown crafting commitment');
    const raw=decode(row.proposal_json),p=ProposalSchema.parse(raw);
    const terms={kind:'craft_production',spell_id:i.spell_id,skill_id:i.skill_id,demand_id:i.demand_id,
      demand_version:i.demand_version,inputs:i.inputs,output:i.output};
    if(payloadHash(raw)!==row.proposal_hash||p.commitment_id!==i.commitment_id||p.participants.length!==1
      ||p.participants[0]!==i.soul_id||payloadHash(p.terms)!==payloadHash(terms)
      ||Number(row.deadline_ms)!==p.deadline_ms||i.expires_ms>p.deadline_ms||row.state!==state||Number(row.version)!==version)
      throw new WorkConflict('crafting terms or revision changed');
    const [members]=await c.execute<RowDataPacket[]>('SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
    if(members.length!==1||Number(members[0]!.soul_id)!==i.soul_id||Number(members[0]!.accepted)!==1
      ||Number(members[0]!.reserved_soul_id)!==i.soul_id)throw new WorkConflict('crafter not reserved');
  }
  private async event(c:PoolConnection,id:string){
    const [rows]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment_event WHERE operation_id=?',[id]);
    if(!rows[0])return null;
    const payload=decode(rows[0].payload_json);
    if(payloadHash(payload)!==rows[0].payload_hash)throw new WorkConflict('crafting journal integrity');
    return {row:rows[0],payload};
  }
  private async journal(c:PoolConnection,id:string,i:Intent,payload:unknown,state:string,version:number){
    await c.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
      VALUES(?,?,?,CAST(? AS JSON),?,?)`,[id,i.commitment_id,payloadHash(payload),JSON.stringify(payload),state,version]);
  }
  async issue(raw:unknown){
    const i=CraftProductionIntent.parse(raw);
    if(!this.cohort.has(i.soul_id)||i.expected_version>0xfffffffd)throw new WorkConflict('crafting scope invalid');
    return this.tx(async c=>{
      await c.execute('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[i.commitment_id]);
      const payload={kind:'craft_production_dispatch',intent:i},prior=await this.event(c,i.operation_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==i.commitment_id
          ||prior.row.resulting_state!=='indeterminate'||Number(prior.row.resulting_version)!==i.expected_version+1)
          throw new WorkConflict('crafting dispatch identity reused');
        return {intent:i,duplicate:true,command_authorized:false};
      }
      if(this.now()<i.issued_ms||this.now()>=i.expires_ms)throw new WorkConflict('crafting intent expired');
      await this.actor(c,i);await this.agreement(c,i,'accepted',i.expected_version);
      await reserveCraftDemand(c,i,this.cohort,this.now());await this.authority.offer(c,i);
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
      const [quarantine]=await c.execute<RowDataPacket[]>('SELECT reconciliation_id FROM soul_craft_production_reconciliation WHERE operation_id=? FOR SHARE',[r.operation_id]);
      if(quarantine.length)throw new WorkConflict('production operation permanently quarantined');
      const payload={kind:'craft_production_settlement',receipt:r},prior=await this.event(c,q.receipt_id);
      if(prior){
        if(payloadHash(prior.payload)!==payloadHash(payload)||prior.row.commitment_id!==r.commitment_id
          ||prior.row.resulting_state!=='fulfilled'||Number(prior.row.resulting_version)!==r.expected_version+2)
          throw new WorkConflict('crafting receipt identity reused');
        return {state:'fulfilled' as const,duplicate:true,command_authorized:false,completion_certified:false};
      }
      const dispatch=await this.event(c,r.operation_id);
      if(dispatch?.payload?.kind!=='craft_production_dispatch'||dispatch.row.commitment_id!==r.commitment_id
        ||dispatch.row.resulting_state!=='indeterminate'||Number(dispatch.row.resulting_version)!==r.expected_version+1)
        throw new WorkConflict('crafting dispatch missing');
      const i=CraftProductionIntent.parse(dispatch.payload.intent);
      if(!validateCraftProduction(i,r,this.now()).acknowledged)throw new WorkConflict('crafting evidence unresolved');
      await this.actor(c,i);await this.agreement(c,i,'indeterminate',i.expected_version+1);await this.authority.receipt(c,i,r);
      await recordCraftProduction(c,i);
      await c.execute("UPDATE soul_commitment SET state='fulfilled',version=version+1,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[i.commitment_id]);
      await c.execute('UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?',[i.commitment_id]);
      await this.journal(c,q.receipt_id,i,payload,'fulfilled',i.expected_version+2);
      return {state:'fulfilled' as const,duplicate:false,command_authorized:false,completion_certified:false};
    });
  }
}
