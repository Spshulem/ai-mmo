import {z} from "zod";
import {QuestCancellationReceipt} from "./living-world/quest-cancellation.ts";

/** Decode an immutable AI-thread snapshot; never derive receipts from chat. */
export function parseNativeQuestCancellation(text:string){
  const invalid=()=>({available:false as const,reason:"invalid"});
  if(text.length>1024)return invalid();
  const fields:Record<string,unknown>={};
  const numbers=new Set(["expected_version","soul_id","character_guid","generation","quest_id","group_id","observed_ms","selected_quest_id","captured_ms","read_ms"]);
  for(const token of text.trim().split(/\s+/)){
    const pair=/^([a-z_]+)=([a-z0-9_.+-]+)$/.exec(token);
    if(!pair||Object.hasOwn(fields,pair[1]!))return invalid();
    fields[pair[1]!]=numbers.has(pair[1]!)?Number(pair[2]):pair[2];
  }
  if(fields.format==="native-quest-cancellation-v1"&&fields.unavailable==="1"&&
    Object.keys(fields).every(k=>["format","unavailable","captured_ms","read_ms"].includes(k)))
    return {available:false as const,reason:"not_observed"};
  if(fields.tagged_focus_revoked!=="0"&&fields.tagged_focus_revoked!=="1")return invalid();
  fields.tagged_focus_revoked=fields.tagged_focus_revoked==="1";
  const schema=QuestCancellationReceipt.extend({captured_ms:z.number().int().min(0).max(0xffffffff),read_ms:z.number().int().min(0).max(0xffffffff)});
  const parsed=schema.safeParse(fields);
  if(!parsed.success)return invalid();
  const {captured_ms,read_ms,...receipt}=parsed.data;
  const age=(read_ms-captured_ms+0x100000000)%0x100000000;
  if(age>5000)return {available:false as const,reason:"stale"};
  // Receipt observed_ms is preserved: repeated reads do not refresh authority.
  return {available:true as const,age_ms:age,receipt,completion_certified:false as const};
}
