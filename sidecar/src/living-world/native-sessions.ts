import {z} from "zod";
import type {Pool,PoolConnection,RowDataPacket} from "mysql2/promise";
import {payloadHash,WorkConflict} from "./actions.ts";
const number=z.number().int().nonnegative().safe();
export const BootSchema=z.object({boot_id:z.string().uuid(),started_ms:number}).strict();
export const NativeSessionSchema=z.object({boot_id:z.string().uuid(),soul_id:number.positive(),character_guid:number.positive(),
  generation:number,sequence_number:number.positive(),online:z.boolean(),is_bot:z.literal(true),observed_ms:number}).strict();
type Session=z.infer<typeof NativeSessionSchema>;
type StoredSession=Session&{payload_hash:string};
export function sessionUpdate(prior:StoredSession|null,next:Session,now:number){
  if(now-next.observed_ms>30000||next.observed_ms-now>5000)throw new WorkConflict("stale actor observation");
  if(!prior||prior.boot_id!==next.boot_id)return "update";
  if(next.sequence_number===prior.sequence_number){
    if(prior.payload_hash!==payloadHash(next))throw new WorkConflict("native sequence reused");
    return "duplicate";
  }
  if(next.sequence_number<prior.sequence_number||next.generation<prior.generation||next.observed_ms<prior.observed_ms)throw new WorkConflict("native actor observation reordered");
  // A logout ends its own login: protocol v2 generations count logins, so the offline report of a body keeps the
  // generation it was online in (3.3.5's Lua epochs count the logout too). Coming back online needs a new one.
  const sameLoginLogout=!!prior.online&&!next.online&&next.character_guid===prior.character_guid;
  if(next.generation===prior.generation&&!sameLoginLogout&&(next.online!==!!prior.online||next.character_guid!==prior.character_guid))throw new WorkConflict("session transition requires new generation");
  return "update";
}
export class NativeSessionStore{
  constructor(private db:Pool,private cohort:ReadonlySet<number>,private clock=Date.now){}
  private async tx<T>(fn:(conn:PoolConnection)=>Promise<T>){
    for(let attempt=0;;attempt++){
      const c=await this.db.getConnection();
      try{await c.beginTransaction();const value=await fn(c);await c.commit();return value;}
      catch(e){await c.rollback();if(attempt>=2||(e as {code?:string}).code!=="ER_LOCK_DEADLOCK")throw e;}
      finally{c.release();}
      // Only MySQL's confirmed transaction rollback is retried, at most twice.
      // These transactions perform no external effects; unknown commits are not retried.
    }
  }
  async boot(raw:unknown){
    const input=BootSchema.parse(raw);
    return this.tx(async c=>{
      const [rows]=await c.execute<RowDataPacket[]>("SELECT boot_id,started_ms FROM soul_native_runtime WHERE singleton=1 FOR UPDATE");
      const prior=rows[0];
      if(!prior){
        const now=this.clock();if(input.started_ms-now>5000)throw new WorkConflict("future boot registration");
        await c.execute("INSERT INTO soul_native_runtime(singleton,boot_id,started_ms) VALUES(1,?,?)",[input.boot_id,input.started_ms]);
        return {boot_id:input.boot_id};
      }
      if(prior.boot_id===input.boot_id){if(Number(prior.started_ms)!==input.started_ms)throw new WorkConflict("boot identity reused");return {boot_id:input.boot_id};}
      if(input.started_ms<=Number(prior.started_ms))throw new WorkConflict("retired native boot");
      const now=this.clock();if(input.started_ms-now>5000)throw new WorkConflict("future boot registration");
      await c.execute("UPDATE soul_native_runtime SET boot_id=?,started_ms=? WHERE singleton=1",[input.boot_id,input.started_ms]);
      return {boot_id:input.boot_id};
    });
  }
  async observe(raw:unknown){
    const input=NativeSessionSchema.parse(raw);
    if(!this.cohort.has(input.soul_id))throw new WorkConflict("actor not enrolled");
    return this.tx(async c=>{
      const boot=await this.currentBoot(c);
      if(boot!==input.boot_id)throw new WorkConflict("retired native boot");
      const [mapping]=await c.execute<RowDataPacket[]>("SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE",[input.soul_id]);
      if(mapping.length!==1||Number(mapping[0]!.character_guid)!==input.character_guid)throw new WorkConflict("native body mapping changed");
      // Lock the stable mapping row above before a possibly absent registry row.
      // This serializes concurrent first observations of the same mapped soul.
      const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM soul_native_actor_session WHERE soul_id=? FOR UPDATE",[input.soul_id]);
      const r=rows[0];
      const prior=r?{...r,character_guid:Number(r.character_guid),generation:Number(r.generation),sequence_number:Number(r.sequence_number),observed_ms:Number(r.observed_ms)} as StoredSession:null;
      const result=sessionUpdate(prior,input,this.clock());
      if(result==="update")await c.execute(`INSERT INTO soul_native_actor_session(soul_id,character_guid,boot_id,generation,sequence_number,online,observed_ms,payload_hash)
        VALUES(?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE character_guid=VALUES(character_guid),boot_id=VALUES(boot_id),generation=VALUES(generation),sequence_number=VALUES(sequence_number),online=VALUES(online),observed_ms=VALUES(observed_ms),payload_hash=VALUES(payload_hash)`,
        [input.soul_id,input.character_guid,input.boot_id,input.generation,input.sequence_number,input.online,input.observed_ms,payloadHash(input)]);
      return {result};
    });
  }
  async currentBoot(c:PoolConnection){const [rows]=await c.execute<RowDataPacket[]>("SELECT boot_id FROM soul_native_runtime WHERE singleton=1 FOR SHARE");if(!rows[0])throw new WorkConflict("native runtime unregistered");return String(rows[0].boot_id);}
  async currentActor(c:PoolConnection,soul:number){
    if(!this.cohort.has(soul))return null;
    const [rows]=await c.execute<RowDataPacket[]>("SELECT * FROM soul_native_actor_session WHERE soul_id=? FOR SHARE",[soul]);
    const row=rows[0],now=this.clock();
    if(!row||!row.online||now-Number(row.observed_ms)>30000||Number(row.observed_ms)-now>5000)return null;
    return {character_guid:Number(row.character_guid),generation:Number(row.generation),boot_id:String(row.boot_id)};
  }
}
