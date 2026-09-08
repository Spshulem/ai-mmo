import {z} from "zod";
import type {Pool} from "mysql2/promise";
import {CommitmentStore, type Proposal} from "./commitments.ts";
import {QuestEvidenceSchema,questTermsHash,recordQuestEvidence,nativeQuestAuthority,type QuestEvidence} from "./quest-evidence.ts";
import {NativeSessionStore} from "./native-sessions.ts";
export const QuestOpportunitySchema=z.object({
  opportunity_id:z.string().uuid(),boot_id:z.string().uuid(),
  observed_ms:z.number().int().positive().safe(),quest_id:z.number().int().positive().safe(),
  rendezvous:z.literal("quest_objective").optional(),
  members:QuestEvidenceSchema.shape.members,
}).strict();
export function questOpportunity(raw:unknown):{proposal:Proposal;evidence:QuestEvidence}{
  const input=QuestOpportunitySchema.parse(raw);
  const members=[...input.members].sort((a,b)=>a.soul_id-b.soul_id);
  const proposal:Proposal={commitment_id:input.opportunity_id,source_event_id:input.opportunity_id,
    participants:members.map(m=>m.soul_id),terms:{kind:"quest",quest_id:input.quest_id,...(input.rendezvous?{rendezvous:input.rendezvous}:{})},deadline_ms:input.observed_ms+900000};
  // Reusing an opportunity ID reuses identical terms/deadline; never mint a
  // fresh commitment merely because an HTTP response was lost.
  return {proposal,evidence:{format:"native-quest-commitment-v1",event_id:input.opportunity_id,
    boot_id:input.boot_id,commitment_id:input.opportunity_id,terms_hash:questTermsHash(proposal),
    expected_version:0,actor_soul_id:members[0]!.soul_id,occurred_at_ms:input.observed_ms,
    quest_id:input.quest_id,kind:"proposal",members}};
}
export async function recordQuestOpportunity(db:Pool,cohort:ReadonlySet<number>,raw:unknown,clock=Date.now,allowRendezvous=false){
  const {proposal,evidence}=questOpportunity(raw);
  const native=new NativeSessionStore(db,cohort,clock);
  const conn=await db.getConnection();
  try{await conn.beginTransaction();const boot=await native.currentBoot(conn);
    await recordQuestEvidence(conn,evidence,boot,cohort,clock());await conn.commit();
  }catch(error){await conn.rollback();throw error;}finally{conn.release();}
  // Evidence may exist without a proposal if authority changes between the two
  // transactions. That orphan is not a reservation or an executable action.
  const store=new CommitmentStore(db,nativeQuestAuthority({cohort,clock,allowRendezvous,
    bootId:c=>native.currentBoot(c),currentActor:(c,id)=>native.currentActor(c,id)}),clock);
  const result=await store.propose(proposal);
  return {commitment_id:proposal.commitment_id,terms_hash:evidence.terms_hash,deadline_ms:proposal.deadline_ms,...result};
}
