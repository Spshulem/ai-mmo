import {z} from 'zod';
import {payloadHash,WorkConflict} from './actions.ts';
import {RendezvousActor,RendezvousScopeSchema} from './rendezvous.ts';

const time=z.number().int().positive().safe(),uuid=z.string().uuid();
const terminal=new Set(['wait_expired','stalled','expired','interrupted','cancelled']);
const point=z.object({map_id:z.number().int().nonnegative().max(65535),
  phase_mask:z.number().int().positive().max(0xffffffff),x:z.number().finite(),y:z.number().finite(),z:z.number().finite()}).strict();
const observation=z.object({actor:RendezvousActor,position:point,checked_ms:time,
  state:z.enum(['traveling','waiting','wait_expired','stalled','expired','interrupted','cancelled']),
  // Native eligibility is observed, not asserted by a language-model tool.
  eligible:z.boolean()}).strict();
export const RendezvousDispatch=z.object({operation_id:uuid,scope:RendezvousScopeSchema,
  issued_ms:time,expires_ms:time}).strict().refine(d=>d.expires_ms>d.issued_ms&&d.expires_ms-d.issued_ms<=300000);
// One owning-thread sample of both actors, not separately timed arrival claims.
export const RendezvousResult=z.object({format:z.literal('native-rendezvous-result-v1'),event_id:uuid,
  operation_id:uuid,commitment_id:uuid,boot_id:uuid,spawn_id:z.number().int().positive().max(0xffffffff),
  observed_ms:time,actors:z.array(observation).length(2)}).strict();

/** Reconciliation projection only. Callers must authenticate the native sample,
 * load the durable dispatch and recheck sessions. A meeting observation never
 * releases actors still waiting, settles a trade, or authorizes native replay. */
export function validateRendezvousResult(rawDispatch:unknown,rawResult:unknown,now=Date.now()){
  const d=RendezvousDispatch.parse(rawDispatch),r=RendezvousResult.parse(rawResult),s=d.scope;
  time.parse(now);
  if(r.operation_id!==d.operation_id||r.commitment_id!==s.commitment_id||r.boot_id!==s.boot_id||r.spawn_id!==s.terms.meeting.spawn_id)
    throw new WorkConflict('rendezvous result identity changed');
  if(r.observed_ms<d.issued_ms||r.observed_ms>now||now-r.observed_ms>5000)
    throw new WorkConflict('rendezvous result stale');
  const expected=[s.supplier,s.recipient].sort((a,b)=>a.soul_id-b.soul_id);
  const observed=[...r.actors].sort((a,b)=>a.actor.soul_id-b.actor.soul_id);
  for(let index=0;index<2;index++){
    const a=observed[index]!;
    if(payloadHash(a.actor)!==payloadHash(expected[index]))throw new WorkConflict('rendezvous result actor changed');
    // Native terminal legs are immutable and cannot restart. A fresh pair read
    // can confirm an earlier terminal transition; it must not refresh the
    // evaluation age of a still-traveling or waiting leg.
    if(a.checked_ms<d.issued_ms||a.checked_ms>r.observed_ms||(!terminal.has(a.state)&&now-a.checked_ms>5000))
      throw new WorkConflict('rendezvous leg observation stale');
  }
  const distance=(a:z.infer<typeof point>,b:z.infer<typeof point>)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);
  const [a,b]=observed as [z.infer<typeof observation>,z.infer<typeof observation>],meeting=s.terms.meeting;
  const together=now<d.expires_ms&&a.state==='waiting'&&b.state==='waiting'&&a.eligible&&b.eligible&&
    a.position.map_id===meeting.map_id&&b.position.map_id===meeting.map_id&&
    (a.position.phase_mask&b.position.phase_mask&meeting.phase_mask)!==0&&
    distance(a.position,meeting)<=5&&distance(b.position,meeting)<=5&&distance(a.position,b.position)<=5;
  return {status:together?'meeting_observed' as const:observed.every(a=>terminal.has(a.state))?'both_legs_ended' as const:'unconfirmed' as const,
    command_authorized:false as const,reservations_releasable:false as const,delivery_verified:false as const};
}
