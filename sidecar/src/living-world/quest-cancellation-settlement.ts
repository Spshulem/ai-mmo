import type {PoolConnection,RowDataPacket} from "mysql2/promise";
import {payloadHash,WorkConflict} from "./actions.ts";
import {StoredCancellationIntent,StoredCancellationAck} from "./quest-cancellation-records.ts";
import {validateQuestCancellation} from "./quest-cancellation.ts";
import {readNativeQuestCancellation} from "../native-objective-reader.ts";

type Context={commitment_id:string;version:number;boot_id:string;quest_id:number;group_id:number;terms_hash:string;released_ms:number;
  acknowledgement_ids:string[];members:{soul_id:number;character_guid:number;generation:number}[]};
/** Called inside the commitment transition transaction. Historical records prove
 * cancellation; a fresh native read proves the revocation still holds. The
 * caller must additionally verify actual group release and current sessions.
 */
export async function verifyCancelledQuest(conn:PoolConnection,context:Context,read=readNativeQuestCancellation){
  if(context.acknowledgement_ids.length!==2||new Set(context.acknowledgement_ids).size!==2||context.members.length!==2)
    throw new WorkConflict("two independent cancellation acknowledgements required");
  const seen=new Set<number>();
  async function record(id:string){
    const [rows]=await conn.execute<RowDataPacket[]>("SELECT payload_json,payload_hash FROM soul_world_event WHERE event_id=? FOR SHARE",[id]);
    if(!rows[0])throw new WorkConflict("cancellation record missing");
    const raw=typeof rows[0].payload_json==="string"?JSON.parse(rows[0].payload_json):rows[0].payload_json;
    if(payloadHash(raw)!==rows[0].payload_hash)throw new WorkConflict("cancellation record integrity mismatch");return raw;
  }
  for(const ackId of context.acknowledgement_ids){
    const ack=StoredCancellationAck.parse(await record(ackId));
    const original=StoredCancellationIntent.parse(await record(ack.request.cancellation_id)),i=original.intent,r=ack.receipt;
    const member=context.members.find(m=>m.soul_id===i.soul_id);
    if(Object.entries(original.request).some(([key,value])=>i[key as keyof typeof i]!==value)||
       ack.intent_hash!==payloadHash(original)||payloadHash(ack.request)!==payloadHash(original.request)||
       original.terms_hash!==context.terms_hash||i.commitment_id!==context.commitment_id||i.expected_version!==context.version||
       i.boot_id!==context.boot_id||i.quest_id!==context.quest_id||i.group_id!==context.group_id||
       !member||member.character_guid!==i.character_guid||member.generation!==i.generation||seen.has(i.soul_id))
      throw new WorkConflict("cancellation does not cover these participants and terms");
    // Validate at the immutable effect time, not by renewing an expired lease.
    if(r.observed_ms>context.released_ms||!validateQuestCancellation(i,r,r.observed_ms).acknowledged)throw new WorkConflict("record is not a prior successful cancellation");
    const live=await read(i.character_guid);
    if(!live.available||!Number.isFinite(live.age_ms)||live.age_ms>5000||live.age_ms<0||payloadHash(live.receipt)!==payloadHash(r))
      throw new WorkConflict("current native cancellation state changed or unavailable");
    seen.add(i.soul_id);
  }
  if(seen.size!==2)throw new WorkConflict("cancellation participant coverage incomplete");
}
