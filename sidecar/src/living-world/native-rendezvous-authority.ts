import type {Pool,PoolConnection,RowDataPacket} from 'mysql2/promise';
import {payloadHash,WorkConflict} from './actions.ts';
import {CommitmentStore,OperationSchema,type CommitmentAuthority} from './commitments.ts';
import {verifyRendezvousObligation} from './rendezvous-obligation.ts';
import {readRendezvousOffer,currentRendezvousScope} from './native-rendezvous-evidence.ts';
import {validateRendezvousOffer,validateRendezvousOffers,type RendezvousScope} from './rendezvous.ts';
import {verifyRendezvousFailure} from './rendezvous-failure.ts';
import {assertDiscoveredMeetingChoices} from './meeting-plan-authority.ts';

/** Must verify the produced obligation, intended demand owner and current
 * availability under this transaction's locks. No permissive default. */
export type RendezvousObligationAuthority=(c:PoolConnection,scope:RendezvousScope)=>Promise<void>;

/** Concrete production assembly; callers cannot substitute model consent or
 * skip the craft/demand verifier. Still no native sending or result authority. */
export function createRendezvousCommitmentStore(db:Pool,cohort:ReadonlySet<number>,scope:RendezvousScope,now=Date.now,requirePlan=false){
  return new CommitmentStore(db,rendezvousCommitmentAuthority(db,cohort,scope,
    async(c,s)=>{await verifyRendezvousObligation(c,s,now());await assertDiscoveredMeetingChoices(c,s,now(),requirePlan);},now),now);
}

export function rendezvousCommitmentAuthority(db:Pool,enrolled:ReadonlySet<number>,configured:RendezvousScope,
  verifyObligation:RendezvousObligationAuthority,now=Date.now):CommitmentAuthority {
  const scope=structuredClone(configured),cohort=new Set(enrolled);
  if(typeof verifyObligation!=='function')throw new WorkConflict('rendezvous obligation authority required');
  return async(c,p,op)=>{
    if(p.commitment_id!==scope.commitment_id||p.terms.kind!=='rendezvous'||
      payloadHash(p.terms)!==payloadHash(scope.terms)||p.participants.length!==2||
      !p.participants.includes(scope.supplier.soul_id)||!p.participants.includes(scope.recipient.soul_id))
      throw new WorkConflict('rendezvous outside configured trial');
    // CommitmentStore independently checks deadline and pre-dispatch state.
    // Retired sessions must not strand a never-dispatched accepted agreement.
    if(op?.action==='expire')return;
    if(op?.action==='decline'){
      // Only a current actor's independently recorded refusal can reject a
      // still-proposed agreement. CommitmentStore owns state/version checks and
      // reservation release; this path never cancels an in-flight native action.
      await currentRendezvousScope(db,c,cohort,scope,now);
      const refusal=await readRendezvousOffer(c,op.evidence_id);
      validateRendezvousOffer(refusal,scope,now(),'decline');
      if(refusal.actor.soul_id!==op.actor_soul_id)throw new WorkConflict('rendezvous refusal actor changed');
      return;
    }
    if(op?.action==='fail'){
      await verifyRendezvousFailure(db,c,cohort,scope,op,now);
      return;
    }
    if(op&&op.action!=='accept'&&op.action!=='dispatch')throw new WorkConflict('unsupported rendezvous transition');
    const source=await readRendezvousOffer(c,p.source_event_id);
    validateRendezvousOffer(source,scope,now());
    if(source.actor.soul_id!==scope.supplier.soul_id||p.deadline_ms<=now()||p.deadline_ms>source.observed_ms+300000)
      throw new WorkConflict('rendezvous source or deadline changed');
    await currentRendezvousScope(db,c,cohort,scope,now);
    await verifyObligation(c,scope);
    if(!op)return;
    const offer=await readRendezvousOffer(c,op.evidence_id);
    validateRendezvousOffer(offer,scope,now());
    if(offer.actor.soul_id!==op.actor_soul_id)throw new WorkConflict('rendezvous consent actor changed');
    if(op.action==='accept')return;
    const [events]=await c.execute<RowDataPacket[]>(
      'SELECT payload_hash,payload_json FROM soul_commitment_event WHERE commitment_id=?',[p.commitment_id]);
    const consents=new Map<number,Awaited<ReturnType<typeof readRendezvousOffer>>>();
    for(const event of events){
      const raw=typeof event.payload_json==='string'?JSON.parse(event.payload_json):event.payload_json;
      if(payloadHash(raw)!==event.payload_hash)throw new WorkConflict('rendezvous acceptance journal integrity');
      const accepted=OperationSchema.parse(raw);
      if(accepted.commitment_id!==p.commitment_id)throw new WorkConflict('rendezvous acceptance identity changed');
      if(accepted.action!=='accept')continue;
      const e=await readRendezvousOffer(c,accepted.evidence_id);
      if(e.actor.soul_id!==accepted.actor_soul_id)throw new WorkConflict('rendezvous acceptance actor changed');
      consents.set(e.actor.soul_id,e);
    }
    validateRendezvousOffers([...consents.values()],scope,now());
    if(consents.get(op.actor_soul_id)?.event_id!==op.evidence_id)
      throw new WorkConflict('rendezvous dispatch requires accepted evidence');
    // Returning permits only the store's durable indeterminate transition.
    // Native sending must check duplicate=false; this authority sends nothing.
  };
}
