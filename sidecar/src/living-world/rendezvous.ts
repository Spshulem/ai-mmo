import {z} from 'zod';
import {payloadHash,WorkConflict} from './actions.ts';

const id=z.number().int().positive().max(0xffffffff);
const revision=z.number().int().nonnegative().safe();
const time=z.number().int().positive().safe();
const uuid=z.string().uuid();
const position=z.object({map_id:z.number().int().nonnegative().max(65535),phase_mask:id,
  x:z.number().finite(),y:z.number().finite(),z:z.number().finite()}).strict();
export const RendezvousActor=z.object({soul_id:id,character_guid:id,generation:revision}).strict();
export const RendezvousTerms=z.object({kind:z.literal('rendezvous'),supplier_soul_id:id,recipient_soul_id:id,
  craft_operation_id:uuid,demand_id:uuid,item_id:id,count:z.number().int().positive().max(100000),
  meeting:position.extend({spawn_id:id}).strict()}).strict();
export const RendezvousOffer=z.object({kind:z.literal('rendezvous_offer'),event_id:uuid,commitment_id:uuid,
  boot_id:uuid,actor:RendezvousActor,peer:RendezvousActor,observed_ms:time,
  decision:z.enum(['meet','decline']),terms:RendezvousTerms,position,
  eligible:z.boolean(),attempted:z.literal(false)}).strict();

export type RendezvousTermsValue=z.infer<typeof RendezvousTerms>;
type Actor=z.infer<typeof RendezvousActor>;
export interface RendezvousScope {
  commitment_id:string; boot_id:string; supplier:Actor; recipient:Actor;
  terms:RendezvousTermsValue;
}
export const RendezvousScopeSchema=z.object({commitment_id:uuid,boot_id:uuid,supplier:RendezvousActor,
  recipient:RendezvousActor,terms:RendezvousTerms}).strict().refine(s=>
  s.supplier.soul_id!==s.recipient.soul_id&&s.supplier.character_guid!==s.recipient.character_guid&&
  s.terms.supplier_soul_id===s.supplier.soul_id&&s.terms.recipient_soul_id===s.recipient.soul_id,
  {message:'rendezvous requires distinct exact actors'});

/** Pure evidence validation, not an authority or a native command. The caller
 * must load authenticated observations, current sessions and the outstanding
 * production obligation transactionally. Model-provided offers cannot consent.
 * A later native recheck must still reject quest/combat/target changes. */
export function validateRendezvousOffer(raw:unknown,scope:RendezvousScope,now=Date.now(),decision:'meet'|'decline'='meet') {
  const offer=RendezvousOffer.parse(raw);
  const terms=RendezvousTerms.parse(scope.terms);
  const supplier=RendezvousActor.parse(scope.supplier),recipient=RendezvousActor.parse(scope.recipient);
  uuid.parse(scope.commitment_id);uuid.parse(scope.boot_id);time.parse(now);
  if(supplier.soul_id===recipient.soul_id||supplier.character_guid===recipient.character_guid||
    terms.supplier_soul_id!==supplier.soul_id||terms.recipient_soul_id!==recipient.soul_id)
    throw new WorkConflict('rendezvous actor scope changed');
  const actor=offer.actor.soul_id===supplier.soul_id?supplier:recipient;
  const peer=actor===supplier?recipient:supplier;
  if(offer.commitment_id!==scope.commitment_id||offer.boot_id!==scope.boot_id||
    payloadHash(offer.actor)!==payloadHash(actor)||payloadHash(offer.peer)!==payloadHash(peer)||
    payloadHash(offer.terms)!==payloadHash(terms))throw new WorkConflict('rendezvous consent changed');
  if(offer.observed_ms>now||now-offer.observed_ms>5000)throw new WorkConflict('rendezvous consent stale');
  if(offer.decision!==decision)throw new WorkConflict('rendezvous decision changed');
  // Refusal needs current identity and exact terms, not travel eligibility.
  // The default remains positive consent for every acceptance/dispatch caller.
  if(decision==='decline')return offer;
  if(!offer.eligible)throw new WorkConflict('rendezvous actor unavailable');
  const p=offer.position,m=terms.meeting;
  // Use unsigned bitmask overlap, matching the native phase eligibility check.
  if(p.map_id!==m.map_id||(p.phase_mask&m.phase_mask)===0||
    Math.hypot(p.x-m.x,p.y-m.y,p.z-m.z)>5000)throw new WorkConflict('rendezvous destination unreachable');
  return offer;
}

export function validateRendezvousOffers(raw:unknown,scope:RendezvousScope,now=Date.now()) {
  const offers=z.array(RendezvousOffer).length(2).parse(raw).map(o=>validateRendezvousOffer(o,scope,now));
  if(offers[0]!.event_id===offers[1]!.event_id||offers[0]!.actor.soul_id===offers[1]!.actor.soul_id)
    throw new WorkConflict('bilateral rendezvous consent missing');
  if((offers[0]!.position.phase_mask&offers[1]!.position.phase_mask&scope.terms.meeting.phase_mask)===0)
    throw new WorkConflict('rendezvous actors cannot share a phase');
  return {supplier:offers.find(o=>o.actor.soul_id===scope.supplier.soul_id)!,
    recipient:offers.find(o=>o.actor.soul_id===scope.recipient.soul_id)!,command_authorized:false as const};
}
