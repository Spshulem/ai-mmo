import type {Pool,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {RendezvousResult,validateRendezvousResult} from './rendezvous-result.ts';
import {readRendezvousDispatch} from './rendezvous-dispatch.ts';
import {currentRendezvousScope} from './native-rendezvous-evidence.ts';

/** Authenticated native observations only. Ingestion journals evidence, never
 * dispatches, transfers custody, settles commitments or releases reservations. */
export class RendezvousResultStore {
  private readonly cohort:ReadonlySet<number>;
  constructor(private db:Pool,cohort:ReadonlySet<number>,private trialId:string,private now=Date.now){
    this.cohort=new Set(cohort);
  }
  async record(raw:unknown){
    const r=RendezvousResult.parse(raw);
    if(r.commitment_id!==this.trialId||r.actors.some(a=>!this.cohort.has(a.actor.soul_id)))
      throw new WorkConflict('rendezvous result outside configured trial');
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      // Serialize all results for this commitment before reading its journal.
      const [rows]=await c.execute<RowDataPacket[]>('SELECT commitment_id FROM soul_commitment WHERE commitment_id=? FOR UPDATE',[r.commitment_id]);
      if(rows.length!==1)throw new WorkConflict('rendezvous commitment missing');
      const [prior]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_world_event WHERE event_id=? FOR SHARE',[r.event_id]);
      if(prior.length){
        const e=prior[0]!,source=e.payload_exact_text??e.payload_json;
        const stored=typeof source==='string'?JSON.parse(source):source;
        if(e.payload_hash!==payloadHash(stored)||payloadHash(stored)!==payloadHash(r)||
          Number(e.actor_soul_id)!==r.actors[0]!.actor.soul_id||Number(e.occurred_at_ms)!==r.observed_ms)
          throw new WorkConflict('rendezvous result event reused');
        // Acknowledgement only, including after a restart. Never refresh the
        // observation timestamp or reinterpret old evidence as current success.
        await c.commit();return {duplicate:true,command_authorized:false as const,reservations_releasable:false as const};
      }
      const {dispatch}=await readRendezvousDispatch(c,r.operation_id);
      if(dispatch.scope.commitment_id!==r.commitment_id)throw new WorkConflict('rendezvous result dispatch changed');
      await currentRendezvousScope(this.db,c,this.cohort,dispatch.scope,this.now);
      const result=validateRendezvousResult(dispatch,r,this.now());
      const exact=JSON.stringify(r);
      await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json,payload_exact_text) VALUES(?,?,?,?,CAST(? AS JSON),?)',
        [r.event_id,r.actors[0]!.actor.soul_id,r.observed_ms,payloadHash(r),exact,exact]);
      await c.commit();return {duplicate:false,...result};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
