import {z} from 'zod';
import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {NativeSessionStore} from './native-sessions.ts';
import {payloadHash,WorkConflict} from './actions.ts';
const integer=z.number().int().nonnegative().safe();
export const ItemDemandObservation=z.object({event_id:z.string().uuid(),boot_id:z.string().uuid(),
  soul_id:integer.positive(),character_guid:integer.positive().max(0xffffffff),generation:integer,
  item_id:integer.positive().max(0xffffffff),expected_version:integer,
  desired_count:integer.min(1).max(20),owned_count:integer.max(100000),usable:z.boolean(),
  observed_ms:integer.positive().max(Number.MAX_SAFE_INTEGER-30000),
}).strict();
const DemandReceipt=z.object({demand_id:z.string().uuid(),version:integer.positive(),
  remaining:integer.max(20),expires_ms:integer.positive(),command_authorized:z.literal(false),
  completion_certified:z.literal(false)}).strict();
export function demandRemaining(raw:unknown,now=Date.now()){
  const q=ItemDemandObservation.parse(raw);
  if(!Number.isSafeInteger(now)||now<0||now-q.observed_ms>=30000||q.observed_ms-now>5000)
    throw new WorkConflict('stale demand observation');
  return q.usable?Math.max(0,q.desired_count-q.owned_count):0;
}
export class ItemDemandStore{
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private now=Date.now){}
  /** Scheduling hints only: refresh native recipe/stock observations for goods
   * already produced and still owed. Never resurrect stale demand as authority. */
  async owedRefreshHints(c:PoolConnection){
    if(!this.cohort.size)return [];
    const [rows]=await c.execute<RowDataPacket[]>(`SELECT DISTINCT d.soul_id,d.item_id,d.observed_ms
      FROM soul_craft_demand_reservation r JOIN soul_item_demand d ON d.demand_id=r.demand_id AND d.item_id=r.item_id
      WHERE r.state='produced' AND r.delivery_operation_id IS NULL AND r.delivered_ms IS NULL AND r.output_count>0
        AND d.soul_id IN (${[...this.cohort].map(()=>'?').join(',')})
      ORDER BY d.observed_ms,d.soul_id,d.item_id LIMIT 50`,[...this.cohort]);
    return rows.map(row=>({soul_id:integer.positive().parse(Number(row.soul_id)),
      item_id:integer.positive().max(0xffffffff).parse(Number(row.item_id))}));
  }
  async revision(soulId:number,itemId:number){
    if(!this.cohort.has(soulId))throw new WorkConflict('actor not enrolled');
    integer.positive().max(0xffffffff).parse(itemId);
    const [rows]=await this.db.execute<RowDataPacket[]>('SELECT version FROM soul_item_demand WHERE soul_id=? AND item_id=?',[soulId,itemId]);
    return {soul_id:soulId,item_id:itemId,version:integer.parse(Number(rows[0]?.version??0)),
      command_authorized:false,completion_certified:false};
  }
  /** Read within the planner transaction. Historical receipts are not inputs.
   * Rows are locked only for this read; no inventory or demand is reserved. */
  async current(c:PoolConnection,boot:string){
    if(!this.cohort.size)return [];
    const now=this.now();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-5000)throw new WorkConflict('invalid demand clock');
    const [rows]=await c.execute<RowDataPacket[]>(`SELECT d.demand_id,d.soul_id,d.item_id,d.version,d.remaining,d.expires_ms
      FROM soul_item_demand d JOIN soul_playerbot m ON m.soul_id=d.soul_id AND m.character_guid=d.character_guid
      JOIN soul_native_actor_session a ON a.soul_id=d.soul_id AND a.character_guid=d.character_guid
        AND a.boot_id=d.boot_id AND a.generation=d.generation
      WHERE d.soul_id IN (${[...this.cohort].map(()=>'?').join(',')}) AND d.boot_id=? AND a.online=1
        AND a.observed_ms>? AND a.observed_ms<=? AND d.observed_ms>? AND d.observed_ms<=?
        AND d.expires_ms>? AND d.remaining>0
      ORDER BY d.expires_ms,d.soul_id,d.item_id LIMIT 100 FOR SHARE`,
      [...this.cohort,boot,now-30000,now+5000,now-30000,now+5000,now]);
    return rows.map(row=>({demand_id:z.string().uuid().parse(row.demand_id),
      soul_id:integer.positive().parse(Number(row.soul_id)),item_id:integer.positive().max(0xffffffff).parse(Number(row.item_id)),
      version:integer.positive().parse(Number(row.version)),remaining:integer.max(20).parse(Number(row.remaining)),
      expires_ms:integer.positive().parse(Number(row.expires_ms))}));
  }
  async observe(raw:unknown){
    const q=ItemDemandObservation.parse(raw),hash=payloadHash(q);
    if(!this.cohort.has(q.soul_id))throw new WorkConflict('actor not enrolled');
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      const native=new NativeSessionStore(this.db,this.cohort,this.now);
      const boot=await native.currentBoot(c);
      const [mapping]=await c.execute<RowDataPacket[]>('SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[q.soul_id]);
      if(mapping.length!==1||Number(mapping[0]!.character_guid)!==q.character_guid)throw new WorkConflict('body mapping changed');
      const [prior]=await c.execute<RowDataPacket[]>('SELECT payload_hash,result_json FROM soul_item_demand_event WHERE event_id=? FOR UPDATE',[q.event_id]);
      if(prior[0]){
        if(prior[0].payload_hash!==hash)throw new WorkConflict('demand event identity reused');
        const result=DemandReceipt.parse(typeof prior[0].result_json==='string'?JSON.parse(prior[0].result_json):prior[0].result_json);
        await c.commit();return {...result,duplicate:true};
      }
      const actor=await native.currentActor(c,q.soul_id);
      if(boot!==q.boot_id||!actor||actor.boot_id!==boot||actor.generation!==q.generation||actor.character_guid!==q.character_guid)
        throw new WorkConflict('stale demand actor');
      const remaining=demandRemaining(q,this.now());
      const [rows]=await c.execute<RowDataPacket[]>('SELECT demand_id,version,observed_ms FROM soul_item_demand WHERE soul_id=? AND item_id=? FOR UPDATE',[q.soul_id,q.item_id]);
      const row=rows[0];
      if(Number(row?.version??0)!==q.expected_version||q.expected_version>=Number.MAX_SAFE_INTEGER||
        (row&&Number(row.observed_ms)>q.observed_ms))throw new WorkConflict('demand revision changed');
      if(!row){
        const [counts]=await c.execute<RowDataPacket[]>('SELECT COUNT(*) n FROM soul_item_demand WHERE soul_id=?',[q.soul_id]);
        if(Number(counts[0]!.n)>=16)throw new WorkConflict('demand catalog limit');
      }
      const result={demand_id:String(row?.demand_id??q.event_id),version:q.expected_version+1,remaining,
        expires_ms:q.observed_ms+30000,command_authorized:false,completion_certified:false};
      // Never use a multi-unique-key upsert: an identity collision must not
      // update another soul's demand. The mapping lock serializes this actor.
      if(row)await c.execute(`UPDATE soul_item_demand SET version=?,remaining=?,observed_ms=?,expires_ms=?,
        boot_id=?,character_guid=?,generation=? WHERE soul_id=? AND item_id=?`,
        [result.version,remaining,q.observed_ms,result.expires_ms,q.boot_id,q.character_guid,q.generation,q.soul_id,q.item_id]);
      else await c.execute(`INSERT INTO soul_item_demand(soul_id,item_id,demand_id,version,remaining,observed_ms,expires_ms,boot_id,character_guid,generation)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [q.soul_id,q.item_id,result.demand_id,result.version,remaining,q.observed_ms,result.expires_ms,q.boot_id,q.character_guid,q.generation]);
      await c.execute('INSERT INTO soul_item_demand_event(event_id,payload_hash,result_json) VALUES(?,?,?)',[q.event_id,hash,JSON.stringify(result)]);
      await c.commit();return {...result,duplicate:false};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
