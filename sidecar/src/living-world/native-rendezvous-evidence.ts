import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {NativeSessionStore} from './native-sessions.ts';
import {RendezvousOffer,validateRendezvousOffer,type RendezvousScope} from './rendezvous.ts';

export async function currentRendezvousScope(db:Pool,c:PoolConnection,cohort:ReadonlySet<number>,scope:Pick<RendezvousScope,'boot_id'|'supplier'|'recipient'>,now=Date.now){
  const native=new NativeSessionStore(db,cohort,now),boot=await native.currentBoot(c);
  if(boot!==scope.boot_id)throw new WorkConflict('rendezvous boot changed');
  for(const actor of [scope.supplier,scope.recipient].sort((a,b)=>a.soul_id-b.soul_id)){
    if(!cohort.has(actor.soul_id))throw new WorkConflict('rendezvous actor not enrolled');
    const [mapping]=await c.execute<RowDataPacket[]>(
      'SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR UPDATE',[actor.soul_id]);
    const session=await native.currentActor(c,actor.soul_id);
    if(mapping.length!==1||Number(mapping[0]!.character_guid)!==actor.character_guid||!session||
      session.boot_id!==boot||session.character_guid!==actor.character_guid||session.generation!==actor.generation)
      throw new WorkConflict('rendezvous actor changed');
  }
}

/** Reads only the native evidence journal. Never fall back to chat/model text. */
export async function readRendezvousOffer(c:PoolConnection,eventId:string){
  const [rows]=await c.execute<RowDataPacket[]>(
    'SELECT actor_soul_id,occurred_at_ms,payload_hash,payload_json,payload_exact_text FROM soul_world_event WHERE event_id=? FOR SHARE',[eventId]);
  if(rows.length!==1)throw new WorkConflict('rendezvous evidence missing');
  const row=rows[0]!,source=row.payload_exact_text??row.payload_json;
  const raw=typeof source==='string'?JSON.parse(source):source;
  const offer=RendezvousOffer.parse(raw);
  if(offer.event_id!==eventId||payloadHash(raw)!==row.payload_hash||
    Number(row.actor_soul_id)!==offer.actor.soul_id||Number(row.occurred_at_ms)!==offer.observed_ms)
    throw new WorkConflict('rendezvous evidence integrity');
  return offer;
}

/** Authenticated native transport only. Recording never reserves actors,
 * authorizes movement, proves an obligation, or sends a native command.
 * The trial scope is operator-owned, not supplied by the caller of record(). */
export class RendezvousEvidenceStore {
  private readonly scope:RendezvousScope;
  private readonly cohort:ReadonlySet<number>;
  constructor(private db:Pool,cohort:ReadonlySet<number>,scope:RendezvousScope,private now=Date.now){
    this.scope=structuredClone(scope);this.cohort=new Set(cohort);
  }
  async record(raw:unknown){
    const offer=RendezvousOffer.parse(raw),scope=this.scope;
    const c=await this.db.getConnection();
    try{
      await c.beginTransaction();
      // Same boot -> mapping -> session order as the native session registry.
      await currentRendezvousScope(this.db,c,this.cohort,scope,this.now);
      // Stable actor locks serialize retries from this exact two-body trial.
      // A valid duplicate is acknowledgement only, even after offer freshness
      // expires. Acceptance/dispatch must separately revalidate freshness.
      const [prior]=await c.execute<RowDataPacket[]>('SELECT event_id FROM soul_world_event WHERE event_id=?',[offer.event_id]);
      if(prior.length){
        const stored=await readRendezvousOffer(c,offer.event_id);
        if(payloadHash(stored)!==payloadHash(offer))throw new WorkConflict('rendezvous event reused');
        validateRendezvousOffer(offer,scope,offer.observed_ms,offer.decision);
        await c.commit();return {duplicate:true,command_authorized:false as const};
      }
      validateRendezvousOffer(offer,scope,this.now(),offer.decision);
      const exact=JSON.stringify(offer);
      await c.execute('INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json,payload_exact_text) VALUES(?,?,?,?,CAST(? AS JSON),?)',
        [offer.event_id,offer.actor.soul_id,offer.observed_ms,payloadHash(offer),exact,exact]);
      await c.commit();return {duplicate:false,command_authorized:false as const};
    }catch(error){await c.rollback();throw error;}finally{c.release();}
  }
}
