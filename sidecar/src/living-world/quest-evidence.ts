import {z} from "zod";
import type {PoolConnection, RowDataPacket} from "mysql2/promise";
import {payloadHash, WorkConflict} from "./actions.ts";
import {ProposalSchema, type CommitmentAuthority, type Proposal} from "./commitments.ts";
import {verifyCancelledQuest} from "./quest-cancellation-settlement.ts";

const id=z.number().int().positive().safe();
export const QuestEvidenceSchema=z.object({
  format:z.literal("native-quest-commitment-v1"),event_id:z.string().uuid(),
  boot_id:z.string().uuid(),commitment_id:z.string().uuid(),
  terms_hash:z.string().regex(/^[0-9a-f]{64}$/),
  expected_version:z.number().int().nonnegative(),actor_soul_id:id,
  occurred_at_ms:z.number().int().positive().safe(),quest_id:id,
  kind:z.enum(["proposal","accept","decline","cancel","expire","dispatch","start","progress","resume","uncertain","fulfill","fail"]),
  resolution:z.discriminatedUnion("reason",[
    z.object({reason:z.literal("overdue_unfocused_group_released"),original_group_id:id,focus_never_dispatched:z.literal(true)}).strict(),
    z.object({reason:z.literal("cancelled_owned_group_released"),original_group_id:id,
      release_preparation_id:z.string().uuid(),
      acknowledgement_ids:z.array(z.string().uuid()).length(2).refine(v=>new Set(v).size===2)}).strict(),
  ]).optional(),
  members:z.array(z.object({
    soul_id:id,character_guid:id,generation:z.number().int().nonnegative().safe(),
    is_bot:z.literal(true),in_world:z.literal(true),
    map:z.number().int().nonnegative(),instance:z.number().int().nonnegative(),
    phase:z.number().int().positive().max(0xffffffff),x:z.number().finite(),y:z.number().finite(),z:z.number().finite(),
    group_id:z.number().int().nonnegative(),
    team:z.union([z.literal(0),z.literal(1)]).optional(),
    pending_group_invite:z.boolean().optional(),
    quest_status:z.enum(["incomplete","complete","rewarded","absent"]),
    // Consent is a native policy decision for this exact proposal/version, not
    // inferred from generated "happy to help" text or group membership alone.
    decision:z.enum(["accept","decline","cancel","none"]),
    // Native quest-log credit, not proof of damage/healing contribution.
    objective_counts:z.array(z.object({entry:z.number().int().min(-2147483648).max(2147483647).refine(n=>n!==0),
      count:z.number().int().nonnegative().max(65535)}).strict()).max(4)
      .refine(v=>new Set(v.map(c=>c.entry)).size===v.length).optional(),
  }).strict()).length(2),
}).strict();
export type QuestEvidence=z.infer<typeof QuestEvidenceSchema>;
export function questTermsHash(proposal:Proposal){
  return payloadHash({commitment_id:proposal.commitment_id,participants:[...proposal.participants].sort((a,b)=>a-b),terms:proposal.terms,deadline_ms:proposal.deadline_ms});
}
export function validateQuestEvidence(raw:unknown,proposalInput:Proposal,kind:QuestEvidence["kind"],actor:number,version:number,now:number,bootId:string,cohort:ReadonlySet<number>){
  const e=QuestEvidenceSchema.parse(raw),p=ProposalSchema.parse(proposalInput);
  if(p.terms.kind!=="quest"||p.participants.length!==2||p.terms.quest_id!==e.quest_id)throw new WorkConflict("unsupported or different quest terms");
  if(e.commitment_id!==p.commitment_id||e.terms_hash!==questTermsHash(p)||e.expected_version!==version||e.actor_soul_id!==actor||e.kind!==kind)throw new WorkConflict("evidence does not identify this transition");
  if(e.boot_id!==bootId||now-e.occurred_at_ms>30000||e.occurred_at_ms-now>5000)throw new WorkConflict("stale native evidence");
  const ids=e.members.map(m=>m.soul_id);
  if(new Set(ids).size!==2||new Set(e.members.map(m=>m.character_guid)).size!==2||!ids.includes(actor)||ids.some(s=>!p.participants.includes(s)||!cohort.has(s)))throw new WorkConflict("invalid evidence participants");
  const [a,b]=e.members;
  const requiresSharedLocation=["proposal","accept","dispatch","start","progress","resume","fulfill"].includes(kind);
  if(requiresSharedLocation&&(a!.map!==b!.map||a!.instance!==b!.instance||(a!.phase&b!.phase)===0))throw new WorkConflict("participants cannot share this objective");
  const near=Math.hypot(a!.x-b!.x,a!.y-b!.y,a!.z-b!.z)<=60;
  const rendezvous=p.terms.rendezvous==="quest_objective";
  if(rendezvous&&(a!.team===undefined||a!.team!==b!.team))throw new WorkConflict("rendezvous requires native same-team actors");
  // Travel/group establishment is not completed collaboration. Even a remote
  // agreement still requires nearby native group evidence for fulfillment.
  if(requiresSharedLocation&&!near&&(!rendezvous||kind==="fulfill"))throw new WorkConflict("participants are not nearby");
  if(["proposal","accept","dispatch","start"].includes(kind)&&e.members.some(m=>m.quest_status!=="incomplete"))throw new WorkConflict("no shared incomplete quest");
  if(kind==="dispatch"&&e.members.some(m=>m.group_id!==0))throw new WorkConflict("invitation participants already grouped");
  if(["start","progress","fulfill"].includes(kind)&&(!a!.group_id||a!.group_id!==b!.group_id))throw new WorkConflict("native group not observed");
  if(kind==="progress"&&e.members.some(m=>!m.objective_counts||m.quest_status==="absent"))throw new WorkConflict("native quest progress missing");
  if(kind==="fulfill"&&e.members.some(m=>m.quest_status!=="complete"&&m.quest_status!=="rewarded"))throw new WorkConflict("quest completion not observed for both participants");
  if(["accept","decline","cancel"].includes(kind)&&e.members.find(m=>m.soul_id===actor)!.decision!==kind)throw new WorkConflict("explicit participant decision missing");
  if(kind==="fail"&&(!e.resolution||now<p.deadline_ms||e.members.some(m=>m.group_id!==0||m.pending_group_invite!==false||m.quest_status!=="incomplete")))
    throw new WorkConflict("native abandonment settlement missing");
  if(kind!=="fail"&&e.resolution)throw new WorkConflict("resolution on nonterminal evidence");
  if(kind==="resume"&&(now>=p.deadline_ms||!a!.group_id||a!.group_id!==b!.group_id||
    e.members.some(m=>m.quest_status!=="incomplete"||!m.objective_counts)))throw new WorkConflict("native resumption preconditions missing");
  return e;
}

export function nativeQuestAuthority(options:{bootId:(conn:PoolConnection)=>string|Promise<string>;cohort:ReadonlySet<number>;clock?:()=>number;
  abandonmentTrialId?:string;
  cancellationTrialId?:string;
  resumptionTrialId?:string;
  readCancellation?:Parameters<typeof verifyCancelledQuest>[2];
  allowRendezvous?:boolean;
  // Must resolve current native generation, not echo the submitted evidence.
  currentActor:(conn:PoolConnection,soulId:number)=>Promise<{character_guid:number;generation:number;boot_id:string}|null>;
}):CommitmentAuthority{
  return async(conn,proposal,op)=>{
    const evidenceId=op?.evidence_id??proposal.source_event_id;
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT payload_json,payload_hash FROM soul_world_event WHERE event_id=? FOR SHARE",[evidenceId]);
    if(!rows[0])throw new WorkConflict("native evidence unavailable");
    const raw=typeof rows[0].payload_json==="string"?JSON.parse(rows[0].payload_json):rows[0].payload_json;
    if(proposal.terms.kind==="quest"&&proposal.terms.rendezvous&&!options.allowRendezvous)throw new WorkConflict("rendezvous trial disabled");
    if(payloadHash(raw)!==rows[0].payload_hash)throw new WorkConflict("native evidence integrity mismatch");
    const e=validateQuestEvidence(raw,proposal,op?.action??"proposal",op?.actor_soul_id??raw.actor_soul_id,op?.expected_version??0,(options.clock??Date.now)(),await options.bootId(conn),options.cohort);
    if(e.kind==="resume"){
      if(options.resumptionTrialId!==proposal.commitment_id)throw new WorkConflict("resumption trial not authorized");
      const [starts]=await conn.execute<RowDataPacket[]>(`SELECT w.payload_json,w.payload_hash FROM soul_commitment_event j
        JOIN soul_world_event w ON w.event_id=JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.evidence_id'))
        WHERE j.commitment_id=? AND JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.action'))='start'
        ORDER BY j.resulting_version DESC LIMIT 1 FOR SHARE`,[proposal.commitment_id]);
      if(!starts[0])throw new WorkConflict("resumption needs original group evidence");
      const start=QuestEvidenceSchema.parse(typeof starts[0].payload_json==="string"?JSON.parse(starts[0].payload_json):starts[0].payload_json);
      if(payloadHash(start)!==starts[0].payload_hash||start.kind!=="start"||start.boot_id===e.boot_id||
        start.commitment_id!==e.commitment_id||start.terms_hash!==e.terms_hash||
        new Set(start.members.map(m=>m.soul_id)).size!==2||start.members.some(m=>
          !e.members.some(a=>a.soul_id===m.soul_id&&a.character_guid===m.character_guid&&a.group_id===m.group_id)))
        throw new WorkConflict("resumption is not the same group after restart");
      const [prior]=await conn.execute<RowDataPacket[]>(`SELECT j.operation_id FROM soul_commitment_event j
        JOIN soul_world_event w ON w.event_id=JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.evidence_id'))
        WHERE j.commitment_id=? AND JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.action'))='resume'
        AND JSON_UNQUOTE(JSON_EXTRACT(w.payload_json,'$.boot_id'))=? LIMIT 1 FOR SHARE`,[e.commitment_id,e.boot_id]);
      if(prior.length)throw new WorkConflict("resumption already consumed in this runtime");
      const [reserved]=await conn.execute<RowDataPacket[]>("SELECT soul_id,accepted,reserved_soul_id FROM soul_commitment_participant WHERE commitment_id=? FOR SHARE",[e.commitment_id]);
      if(reserved.length!==2||e.members.some(m=>!reserved.some(r=>Number(r.soul_id)===m.soul_id&&r.accepted&&Number(r.reserved_soul_id)===m.soul_id)))
        throw new WorkConflict("resumption reservations changed");
    }
    if(e.kind==="fail"){
      const cancelled=e.resolution?.reason==="cancelled_owned_group_released";
      if((cancelled?options.cancellationTrialId:options.abandonmentTrialId)!==proposal.commitment_id)throw new WorkConflict("reconciliation trial not authorized");
      const [pending]=await conn.execute<RowDataPacket[]>(`SELECT payload_json,payload_hash FROM soul_commitment_event
        WHERE commitment_id=? AND resulting_version=? AND resulting_state='indeterminate' FOR SHARE`,[proposal.commitment_id,e.expected_version]);
      const prior=pending[0]&&(typeof pending[0].payload_json==="string"?JSON.parse(pending[0].payload_json):pending[0].payload_json);
      if(!prior||prior.action!=="uncertain"||payloadHash(prior)!==pending[0]!.payload_hash)throw new WorkConflict("abandonment was not prepared");
      const [starts]=await conn.execute<RowDataPacket[]>(`SELECT w.payload_json,w.payload_hash FROM soul_commitment_event j
        JOIN soul_world_event w ON w.event_id=JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.evidence_id'))
        WHERE j.commitment_id=? AND JSON_UNQUOTE(JSON_EXTRACT(j.payload_json,'$.action'))='start'
        ORDER BY j.resulting_version DESC LIMIT 1 FOR SHARE`,[proposal.commitment_id]);
      if(!starts[0])throw new WorkConflict("no prior native group");
      const start=QuestEvidenceSchema.parse(typeof starts[0].payload_json==="string"?JSON.parse(starts[0].payload_json):starts[0].payload_json);
      if(payloadHash(start)!==starts[0].payload_hash||start.kind!=="start"||start.commitment_id!==proposal.commitment_id||
          start.terms_hash!==questTermsHash(proposal)||start.members.some(m=>m.group_id!==e.resolution!.original_group_id||
            !e.members.some(current=>current.soul_id===m.soul_id&&current.character_guid===m.character_guid)))
        throw new WorkConflict("abandonment does not match original group");
      if(e.resolution?.reason==="cancelled_owned_group_released"){
        const [prepared]=await conn.execute<RowDataPacket[]>("SELECT payload_json,payload_hash FROM soul_world_event WHERE event_id=? FOR SHARE",[e.resolution.release_preparation_id]);
        if(!prepared[0])throw new WorkConflict("native release preparation missing");
        const preparation=QuestEvidenceSchema.parse(typeof prepared[0].payload_json==="string"?JSON.parse(prepared[0].payload_json):prepared[0].payload_json);
        if(payloadHash(preparation)!==prepared[0].payload_hash||preparation.kind!=="uncertain"||preparation.commitment_id!==e.commitment_id||
           preparation.boot_id!==e.boot_id||preparation.expected_version!==e.expected_version||preparation.terms_hash!==e.terms_hash||preparation.quest_id!==e.quest_id||
           preparation.occurred_at_ms>e.occurred_at_ms||e.occurred_at_ms-preparation.occurred_at_ms>30000||
           new Set(preparation.members.map(m=>m.soul_id)).size!==2||new Set(preparation.members.map(m=>m.character_guid)).size!==2||
           preparation.members.some(m=>m.group_id!==e.resolution!.original_group_id||m.pending_group_invite!==false||
             !e.members.some(a=>a.soul_id===m.soul_id&&a.character_guid===m.character_guid&&a.generation===m.generation)))
          throw new WorkConflict("native release preparation changed");
        await verifyCancelledQuest(conn,{
        commitment_id:proposal.commitment_id,version:e.expected_version,boot_id:e.boot_id,quest_id:e.quest_id,
        group_id:e.resolution.original_group_id,terms_hash:e.terms_hash,released_ms:preparation.occurred_at_ms,acknowledgement_ids:e.resolution.acknowledgement_ids,members:e.members,
      },options.readCancellation);
      }
    }
    await verifyMappings(conn,e);
    for(const member of e.members){
      const current=await options.currentActor(conn,member.soul_id);
      if(!current||current.boot_id!==e.boot_id||current.generation!==member.generation||current.character_guid!==member.character_guid)throw new WorkConflict("native actor session changed");
    }
  };
}
async function verifyMappings(conn:PoolConnection,e:QuestEvidence){
  // Source order is irrelevant; persistent soul/body mappings remain authority.
  for(const m of [...e.members].sort((a,b)=>a.soul_id-b.soul_id)){
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT character_guid FROM soul_playerbot WHERE soul_id=? FOR SHARE",[m.soul_id]);
    if(rows.length!==1||Number(rows[0]!.character_guid)!==m.character_guid)throw new WorkConflict("native body mapping changed");
  }
}
// Only an authenticated native producer may invoke this internal function. It
// persists bounded structured facts, never model output or raw chat. HTTP/native
// wiring is deliberately separate so there is no unauthenticated writer route.
export async function recordQuestEvidence(conn:PoolConnection,raw:unknown,bootId:string,cohort:ReadonlySet<number>,now=Date.now()){
  const e=QuestEvidenceSchema.parse(raw);
  if(new Set(e.members.map(m=>m.soul_id)).size!==2||new Set(e.members.map(m=>m.character_guid)).size!==2||!e.members.some(m=>m.soul_id===e.actor_soul_id))throw new WorkConflict("invalid native evidence participants");
  if(e.boot_id!==bootId||now-e.occurred_at_ms>30000||e.occurred_at_ms-now>5000||e.members.some(m=>!cohort.has(m.soul_id)))throw new WorkConflict("native evidence outside current cohort or boot");
  await verifyMappings(conn,e);
  const hash=payloadHash(e);
  await conn.execute(`INSERT INTO soul_world_event(event_id,actor_soul_id,occurred_at_ms,payload_hash,payload_json)
    VALUES(?,?,?,?,CAST(? AS JSON)) ON DUPLICATE KEY UPDATE event_id=event_id`,[e.event_id,e.actor_soul_id,e.occurred_at_ms,hash,JSON.stringify(e)]);
  const [rows]=await conn.execute<RowDataPacket[]>("SELECT payload_hash FROM soul_world_event WHERE event_id=? FOR SHARE",[e.event_id]);
  if(rows[0]?.payload_hash!==hash)throw new WorkConflict("native event identity reused");
  return e.event_id;
}
