import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { payloadHash, WorkConflict } from "./actions.ts";
import {CraftProductionTerms} from './craft-production.ts';
import {MaterialTradeTerms} from './material-trade.ts';
import {RendezvousTerms} from './rendezvous.ts';
import {resolveCoreDialect} from "../core-dialect.ts";
const CRAFTING_SKILL_IDS:readonly number[]=resolveCoreDialect().craftingSkillIds;

const id=z.number().int().positive().safe(), uuid=z.string().uuid();
export const ProposalSchema=z.object({
  commitment_id:uuid, source_event_id:uuid,
  participants:z.array(id).min(1).max(40).refine(v=>new Set(v).size===v.length),
  terms:z.discriminatedUnion("kind",[
    CraftProductionTerms,
    MaterialTradeTerms,
    RendezvousTerms,
    z.object({kind:z.literal("quest"),quest_id:id,rendezvous:z.literal("quest_objective").optional()}).strict(),
    z.object({kind:z.literal("dungeon"),map_id:id,difficulty:z.number().int().min(0).max(3)}).strict(),
    z.object({kind:z.literal("raid"),map_id:id,difficulty:z.number().int().min(0).max(3)}).strict(),
    z.object({kind:z.literal("service"),spell_id:id,recipient_soul_id:id}).strict(),
    z.object({kind:z.literal('training'),spell_id:id,
      skill_id:z.number().int().refine(n=>CRAFTING_SKILL_IDS.includes(n)),
      max_cost:z.number().int().nonnegative().max(2147483647),
      reserve_gold:z.number().int().nonnegative().max(2147483647)}).strict(),
    z.object({kind:z.literal('reagent_purchase'),spell_id:id,item_id:id,
      buy_count:z.number().int().min(1).max(20),needed_count:z.number().int().min(1).max(100000),
      max_cost:z.number().int().nonnegative().max(2147483647),
      reserve_gold:z.number().int().nonnegative().max(2147483647)}).strict(),
  ]), deadline_ms:z.number().int().positive().safe(),
}).strict().refine(p=>['training','reagent_purchase','craft_production'].includes(p.terms.kind)?p.participants.length===1:p.participants.length>=2,
  {message:'training, reagent purchases and crafting require one actor; cooperative commitments require at least two'})
  .refine(p=>!['material_trade','rendezvous'].includes(p.terms.kind)||
    ((p.terms.kind==='material_trade'||p.terms.kind==='rendezvous')&&p.participants.length===2&&
    p.terms.supplier_soul_id!==p.terms.recipient_soul_id&&p.participants.includes(p.terms.supplier_soul_id)&&
    p.participants.includes(p.terms.recipient_soul_id)),{message:'material trade and rendezvous require the exact supplier and recipient'});
export type Proposal=z.infer<typeof ProposalSchema>;
export const OperationSchema=z.object({operation_id:uuid,commitment_id:uuid,
  expected_version:z.number().int().nonnegative(),actor_soul_id:id,evidence_id:uuid,
  action:z.enum(["accept","decline","cancel","expire","dispatch","start","progress","resume","uncertain","fulfill","fail"]),
}).strict();
type Operation=z.infer<typeof OperationSchema>;
export type CommitmentState="proposed"|"accepted"|"executing"|"indeterminate"|"fulfilled"|"failed"|"declined"|"cancelled"|"expired"|"quarantined";
const terminal=new Set<CommitmentState>(["fulfilled","failed","declined","cancelled","expired","quarantined"]);
export function nextCommitmentState(state:CommitmentState, action:Operation["action"], allAccepted:boolean):CommitmentState {
  if(state==="proposed"&&action==="accept")return allAccepted?"accepted":"proposed";
  if(state==="proposed"&&action==="decline")return "declined";
  if((state==="proposed"||state==="accepted")&&action==="cancel")return "cancelled";
  if((state==="proposed"||state==="accepted")&&action==="expire")return "expired";
  // Commit uncertainty BEFORE a native send. An interrupted sender must not
  // leave an accepted plan that can expire and free its actors mid-invitation.
  if(state==="accepted"&&action==="dispatch")return "indeterminate";
  if((state==="accepted"||state==="indeterminate")&&action==="start")return "executing";
  if(state==="executing"&&action==="progress")return "executing";
  if((state==="executing"||state==="indeterminate")&&action==="resume")return "executing";
  if(state==="executing"&&action==="uncertain")return "indeterminate";
  if((state==="executing"||state==="indeterminate")&&action==="fulfill")return "fulfilled";
  if((state==="executing"||state==="indeterminate")&&action==="fail")return "failed";
  throw new WorkConflict("invalid commitment transition");
}
interface Row extends RowDataPacket {commitment_id:string;proposal_hash:string;proposal_json:Proposal|string;state:CommitmentState;version:number;deadline_ms:number}
// Mandatory trusted adapter: verify native source audience/ownership, explicit
// participant consent, and action-specific native evidence using this transaction.
// No HTTP/model-supplied boolean is accepted as proof. There is no permissive
// default verifier and this store alone cannot dispatch native game actions.
export type CommitmentAuthority=(conn:PoolConnection,proposal:Proposal,operation:Operation|null)=>Promise<void>;
export class CommitmentStore {
  constructor(private db:Pool,private authority:CommitmentAuthority,private clock=Date.now){}
  private async tx<T>(fn:(conn:PoolConnection)=>Promise<T>){
    const conn=await this.db.getConnection();
    try{await conn.beginTransaction();const result=await fn(conn);await conn.commit();return result;}
    catch(error){await conn.rollback();throw error;}finally{conn.release();}
  }
  async propose(raw:unknown){
    const proposal=ProposalSchema.parse(raw);
    proposal.participants.sort((a,b)=>a-b);
    if(proposal.terms.kind==="service"&&!proposal.participants.includes(proposal.terms.recipient_soul_id))throw new WorkConflict("service recipient is not a participant");
    const hash=payloadHash(proposal);
    return this.tx(async conn=>{
      // INSERT serializes duplicate proposal identities before checking terms.
      const exact=JSON.stringify(proposal);
      await conn.execute(`INSERT INTO soul_commitment(commitment_id,proposal_hash,proposal_json,deadline_ms,proposal_exact_text)
        VALUES(?,?,CAST(? AS JSON),?,?) ON DUPLICATE KEY UPDATE commitment_id=commitment_id`,
        [proposal.commitment_id,hash,exact,proposal.deadline_ms,exact]);
      const [rows]=await conn.execute<Row[]>("SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE",[proposal.commitment_id]);
      const row=rows[0]!;
      if(row.proposal_hash!==hash)throw new WorkConflict("proposal identity reused");
      const [members]=await conn.execute<RowDataPacket[]>("SELECT soul_id FROM soul_commitment_participant WHERE commitment_id=?",[proposal.commitment_id]);
      if(!members.length){
        if(proposal.deadline_ms<=this.clock()||proposal.deadline_ms>this.clock()+86400000)throw new WorkConflict("invalid commitment deadline");
        await this.authority(conn,proposal,null);
        for(const soul of proposal.participants)await conn.execute("INSERT INTO soul_commitment_participant(commitment_id,soul_id) VALUES(?,?)",[proposal.commitment_id,soul]);
      }
      return {state:row.state,version:row.version};
    });
  }
  async transition(raw:unknown){
    const op=OperationSchema.parse(raw),hash=payloadHash(op);
    return this.tx(async conn=>{
      const [rows]=await conn.execute<Row[]>("SELECT * FROM soul_commitment WHERE commitment_id=? FOR UPDATE",[op.commitment_id]);
      const row=rows[0];if(!row)throw new WorkConflict("unknown commitment");
      const [prior]=await conn.execute<RowDataPacket[]>("SELECT payload_hash,resulting_state,resulting_version FROM soul_commitment_event WHERE operation_id=?",[op.operation_id]);
      if(prior[0]){
        if(prior[0].payload_hash!==hash)throw new WorkConflict("operation identity reused");
        return {state:prior[0].resulting_state as CommitmentState,version:Number(prior[0].resulting_version),duplicate:true};
      }
      if(row.version!==op.expected_version)throw new WorkConflict("stale commitment version");
      const source=row.proposal_exact_text??row.proposal_json;
      const proposal=ProposalSchema.parse(typeof source==='string'?JSON.parse(source):source);
      if(payloadHash(proposal)!==row.proposal_hash)throw new WorkConflict('proposal integrity');
      if(!proposal.participants.includes(op.actor_soul_id))throw new WorkConflict("not a participant");
      const now=this.clock();
      if(op.action==="expire"&&now<Number(row.deadline_ms))throw new WorkConflict("not expired");
      if((op.action==="accept"||op.action==="dispatch"||op.action==="start"||op.action==="resume")&&now>=Number(row.deadline_ms))throw new WorkConflict("commitment expired");
      await this.authority(conn,proposal,op);
      if(op.action==="accept"){
        if(row.state!=="proposed")throw new WorkConflict("not accepting participants");
        // Unique reserved_soul_id arbitrates competing commitments. A conflict
        // rolls back the whole acceptance, never silently steals a reservation.
        await conn.execute("UPDATE soul_commitment_participant SET accepted=TRUE,reserved_soul_id=soul_id WHERE commitment_id=? AND soul_id=?",[op.commitment_id,op.actor_soul_id]);
      }
      const [pending]=await conn.execute<RowDataPacket[]>("SELECT COUNT(*) n FROM soul_commitment_participant WHERE commitment_id=? AND accepted=FALSE",[op.commitment_id]);
      const state=nextCommitmentState(row.state,op.action,Number(pending[0]!.n)===0),version=row.version+1;
      await conn.execute("UPDATE soul_commitment SET state=?,version=?,updated_at=CURRENT_TIMESTAMP(3) WHERE commitment_id=?",[state,version,op.commitment_id]);
      if(terminal.has(state))await conn.execute("UPDATE soul_commitment_participant SET reserved_soul_id=NULL WHERE commitment_id=?",[op.commitment_id]);
      // Authoritative journal and projection input commit together; an Inspector
      // failure cannot erase an accepted plan or its native outcome reference.
      await conn.execute(`INSERT INTO soul_commitment_event(operation_id,commitment_id,payload_hash,payload_json,resulting_state,resulting_version)
        VALUES(?,?,?,CAST(? AS JSON),?,?)`,[op.operation_id,op.commitment_id,hash,JSON.stringify(op),state,version]);
      return {state,version,duplicate:false};
    });
  }
}
