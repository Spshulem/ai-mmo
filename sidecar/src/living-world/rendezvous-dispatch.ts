import type {PoolConnection,RowDataPacket} from 'mysql2/promise';
import {z} from 'zod';
import {payloadHash,WorkConflict} from './actions.ts';
import {OperationSchema,ProposalSchema} from './commitments.ts';
import {readRendezvousOffer} from './native-rendezvous-evidence.ts';
import {RendezvousScopeSchema,validateRendezvousOffer,validateRendezvousOffers} from './rendezvous.ts';
import {RendezvousDispatch} from './rendezvous-result.ts';
const decode=(value:unknown)=>typeof value==='string'?JSON.parse(value):value;

/** Reconstruct an unresolved dispatch from committed evidence, not startup
 * configuration. Caller owns the transaction. No current-session assumption,
 * release, send, or retry is granted by reading historical dispatch evidence. */
export async function readRendezvousDispatch(c:PoolConnection,operationId:string){
  z.string().uuid().parse(operationId);
  const [events]=await c.execute<RowDataPacket[]>(
    'SELECT *,UNIX_TIMESTAMP(created_at)*1000 issued_ms FROM soul_commitment_event WHERE operation_id=? FOR SHARE',[operationId]);
  if(events.length!==1)throw new WorkConflict('rendezvous dispatch missing');
  const event=events[0]!,raw=decode(event.payload_json),op=OperationSchema.parse(raw);
  if(payloadHash(raw)!==event.payload_hash||op.operation_id!==operationId||event.commitment_id!==op.commitment_id||
    op.action!=='dispatch'||event.resulting_state!=='indeterminate'||Number(event.resulting_version)!==op.expected_version+1)
    throw new WorkConflict('rendezvous dispatch integrity');
  const [commitments]=await c.execute<RowDataPacket[]>('SELECT * FROM soul_commitment WHERE commitment_id=? FOR SHARE',[op.commitment_id]);
  const row=commitments[0];
  if(commitments.length!==1||!row||row.state!=='indeterminate'||Number(row.version)!==Number(event.resulting_version))
    throw new WorkConflict('rendezvous dispatch no longer unresolved');
  const proposalRaw=decode(row.proposal_exact_text??row.proposal_json),p=ProposalSchema.parse(proposalRaw);
  if(payloadHash(proposalRaw)!==row.proposal_hash||p.commitment_id!==op.commitment_id||p.terms.kind!=='rendezvous'||
    p.deadline_ms!==Number(row.deadline_ms)||!p.participants.includes(op.actor_soul_id))
    throw new WorkConflict('rendezvous proposal integrity');
  const source=await readRendezvousOffer(c,p.source_event_id);
  if(source.actor.soul_id!==p.terms.supplier_soul_id||source.commitment_id!==p.commitment_id||payloadHash(source.terms)!==payloadHash(p.terms))
    throw new WorkConflict('rendezvous source changed');
  const scope=RendezvousScopeSchema.parse({commitment_id:p.commitment_id,boot_id:source.boot_id,
    supplier:source.actor,recipient:source.peer,terms:p.terms});
  const [accepted]=await c.execute<RowDataPacket[]>(
    'SELECT * FROM soul_commitment_event WHERE commitment_id=? AND resulting_version<? ORDER BY resulting_version FOR SHARE',
    [p.commitment_id,event.resulting_version]);
  const consents=new Map<number,Awaited<ReturnType<typeof readRendezvousOffer>>>();
  let version=0;
  for(const entry of accepted){
    const body=decode(entry.payload_json),a=OperationSchema.parse(body);
    if(payloadHash(body)!==entry.payload_hash||a.action!=='accept'||a.operation_id!==entry.operation_id||
      a.commitment_id!==p.commitment_id||entry.commitment_id!==p.commitment_id||a.expected_version!==version||
      Number(entry.resulting_version)!==++version||!['proposed','accepted'].includes(entry.resulting_state))
      throw new WorkConflict('rendezvous acceptance journal integrity');
    const consent=await readRendezvousOffer(c,a.evidence_id);
    if(consent.actor.soul_id!==a.actor_soul_id)throw new WorkConflict('rendezvous acceptance actor changed');
    consents.set(a.actor_soul_id,consent);
  }
  if(version!==op.expected_version||consents.get(op.actor_soul_id)?.event_id!==op.evidence_id)
    throw new WorkConflict('rendezvous dispatch acceptance missing');
  const issued=Number(event.issued_ms);
  validateRendezvousOffer(source,scope,issued);
  if(p.deadline_ms>source.observed_ms+300000)throw new WorkConflict('rendezvous deadline changed');
  validateRendezvousOffers([...consents.values()],scope,issued);
  const [held]=await c.execute<RowDataPacket[]>('SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR SHARE',[p.commitment_id]);
  if(held.length!==2||held.some(r=>!r.accepted||Number(r.reserved_soul_id)!==Number(r.soul_id)||!p.participants.includes(Number(r.soul_id))))
    throw new WorkConflict('rendezvous actor reservations changed');
  const dispatch=RendezvousDispatch.parse({operation_id:operationId,scope,issued_ms:issued,expires_ms:p.deadline_ms});
  return {dispatch,version:Number(event.resulting_version),command_authorized:false as const};
}
