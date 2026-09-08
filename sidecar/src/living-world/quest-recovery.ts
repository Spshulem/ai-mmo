import type {Pool,RowDataPacket} from "mysql2/promise";
import {z} from "zod";
import {ProposalSchema} from "./commitments.ts";
import {QuestEvidenceSchema,questTermsHash} from "./quest-evidence.ts";
import {NativeSessionStore} from "./native-sessions.ts";
import {WorkConflict,payloadHash} from "./actions.ts";

export const RecoveryQuery=z.object({boot_id:z.string().uuid(),soul_id:z.coerce.number().int().positive().safe()}).strict();
// Observation only: a recovered reservation is never a new command lease.
// Flat response fields allow the native bridge to parse without a JSON runtime.
export async function readQuestRecovery(db:Pool,cohort:ReadonlySet<number>,raw:unknown,clock=Date.now,abandonmentTrialId?:string,indeterminateTrialId=abandonmentTrialId):Promise<Record<string,unknown>>{
  const q=RecoveryQuery.parse(raw);
  if(!cohort.has(q.soul_id))throw new WorkConflict("actor not enrolled");
  const c=await db.getConnection(),native=new NativeSessionStore(db,cohort,clock);
  try{
    await c.beginTransaction();
    if(await native.currentBoot(c)!==q.boot_id)throw new WorkConflict("retired native boot");
    const [rows]=await c.execute<RowDataPacket[]>(`SELECT c.commitment_id,c.proposal_json,c.state,c.version,c.deadline_ms
      FROM soul_commitment c JOIN soul_commitment_participant p ON p.commitment_id=c.commitment_id
      WHERE p.soul_id=? AND p.reserved_soul_id=p.soul_id AND (c.state='executing' OR (c.state='indeterminate' AND c.commitment_id=?))
      ORDER BY c.commitment_id LIMIT 1 FOR SHARE`,[q.soul_id,indeterminateTrialId??""]);
    let plan:Record<string,unknown>|null=null;
    if(rows[0]){
      const row=rows[0],p=ProposalSchema.parse(typeof row.proposal_json==="string"?JSON.parse(row.proposal_json):row.proposal_json);
      if(p.terms.kind!=="quest"||p.participants.length!==2||p.participants.some(id=>!cohort.has(id)))throw new WorkConflict("unsupported recovery cohort");
      const [members]=await c.execute<RowDataPacket[]>(`SELECT p.soul_id,p.accepted,p.reserved_soul_id,m.character_guid
        FROM soul_commitment_participant p JOIN soul_playerbot m ON m.soul_id=p.soul_id
        WHERE p.commitment_id=? ORDER BY p.soul_id FOR SHARE`,[row.commitment_id]);
      if(members.length!==2||members.some(m=>!m.accepted||Number(m.reserved_soul_id)!==Number(m.soul_id)||!p.participants.includes(Number(m.soul_id))))throw new WorkConflict("reservation changed");
      const [starts]=await c.execute<RowDataPacket[]>(`SELECT w.payload_json,w.payload_hash FROM soul_commitment_event e
        JOIN soul_world_event w ON w.event_id=JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.evidence_id'))
        WHERE e.commitment_id=? AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.action'))='start'
        ORDER BY e.resulting_version DESC LIMIT 1 FOR SHARE`,[row.commitment_id]);
      if(!starts[0])throw new WorkConflict("native group receipt unavailable");
      const start=QuestEvidenceSchema.parse(typeof starts[0].payload_json==="string"?JSON.parse(starts[0].payload_json):starts[0].payload_json);
      if(payloadHash(start)!==starts[0].payload_hash)throw new WorkConflict("group receipt integrity mismatch");
      if(start.kind!=="start"||start.commitment_id!==p.commitment_id||start.terms_hash!==questTermsHash(p)
        ||!start.members[0]!.group_id||start.members[0]!.group_id!==start.members[1]!.group_id)throw new WorkConflict("invalid group receipt");
      const actors=[];
      for(const original of start.members){
        const mapped=members.find(m=>Number(m.soul_id)===original.soul_id);
        const current=await native.currentActor(c,original.soul_id);
        if(!mapped||Number(mapped.character_guid)!==original.character_guid||!current||current.boot_id!==q.boot_id||current.character_guid!==original.character_guid)throw new WorkConflict("actor observation unavailable");
        actors.push({...current,soul_id:original.soul_id});
      }
      plan={commitment_id:p.commitment_id,boot_id:q.boot_id,source_boot_id:start.boot_id,quest_id:p.terms.quest_id,terms_hash:questTermsHash(p),
        state:row.state,abandonment_authorized:abandonmentTrialId===p.commitment_id&&clock()>=Number(row.deadline_ms),
        ...(p.terms.rendezvous?{rendezvous:p.terms.rendezvous}:{}),
        version:Number(row.version),deadline_ms:Number(row.deadline_ms),deadline_passed:clock()>=Number(row.deadline_ms),
        group_id:start.members[0]!.group_id,
        first_soul:actors[0]!.soul_id,first_guid:actors[0]!.character_guid,first_generation:actors[0]!.generation,
        second_soul:actors[1]!.soul_id,second_guid:actors[1]!.character_guid,second_generation:actors[1]!.generation};
    }
    await c.commit();
    return {available:plan!==null,observation_only:true,command_authorized:false,...plan};
  }catch(error){await c.rollback();throw error;}finally{c.release();}
}
