import {z} from "zod";

const u32=z.coerce.number().int().min(0).max(0xffffffff);
const bit=z.enum(["0","1"]).transform(v=>v==="1");
const Snapshot=z.object({
  format:z.literal("native-objective-v1"),captured_ms:u32,read_ms:u32,
  quest_id:u32,objective_index:z.coerce.number().int().min(-1).max(9),
  commitment_id:z.union([z.literal("none"),z.string().uuid()]).optional(),
  target_set:bit,target_distance:z.coerce.number().finite().min(-1).max(1000000),
  moving:bit,in_combat:bit,strategy_new_rpg:bit,strategy_follow:bit,
  stuck_attempts:u32,summon_on_group:bit,
  travel_set:bit.optional(),travel_forced:bit.optional(),strategy_travel:bit.optional(),
  travel_entry:z.coerce.number().int().min(-0x80000000).max(0xffffffff).optional(),
  travel_distance:z.coerce.number().finite().min(-1).max(1000000).optional(),
  reagent_selection:z.coerce.number().int().min(0).max(2).optional(),reagent_selection_ms:u32.optional(),
  reagent_lease:bit.optional(),world_tick_max_ms:u32.optional(),
  world_tick_last_ms:u32.optional(),world_tick_p95_ms:u32.optional(),
  activity_all:bit.optional(),activity_all_ms:u32.optional(),
  activity_travel:bit.optional(),activity_travel_ms:u32.optional(),
  activity_move:bit.optional(),activity_move_ms:u32.optional(),
  rendezvous_operation:z.string().uuid().optional(),rendezvous_spawn:u32.refine(n=>n>0).optional(),
  rendezvous_state:z.enum(['traveling','waiting','wait_expired','stalled','expired','interrupted']).optional(),
  rendezvous_checked_ms:u32.optional(),rendezvous_distance:z.coerce.number().finite().min(-1).max(1000000).optional(),
  reagent_reason:z.enum(["none","actor_ineligible","target_protected","spell_unavailable",
    "unsupported_effect","unsupported_output","duplicate_reagent","no_shortage",
    "vendor_not_found","target_inactive","position_unavailable","cross_map"]).optional(),
}).strict().refine(s=>[s.rendezvous_operation,s.rendezvous_spawn,s.rendezvous_state,s.rendezvous_checked_ms,s.rendezvous_distance]
  .filter(v=>v!==undefined).length%5===0)
  .refine(s=>[s.travel_set,s.travel_forced,s.strategy_travel,s.travel_entry,s.travel_distance]
  .filter(v=>v!==undefined).length%5===0)
  .refine(s=>[s.reagent_lease,s.world_tick_max_ms,s.activity_all,s.activity_all_ms,
    s.activity_travel,s.activity_travel_ms,s.activity_move,s.activity_move_ms].filter(v=>v!==undefined).length%8===0)
  .refine(s=>(s.world_tick_last_ms===undefined)===(s.world_tick_p95_ms===undefined))
  .refine(s=>(s.reagent_selection===undefined)===(s.reagent_selection_ms===undefined))
  .refine(s=>s.reagent_reason===undefined || (s.reagent_selection!==undefined &&
    (s.reagent_selection===2?s.reagent_reason!=="none":s.reagent_reason==="none")));

/** Trusted native diagnostic only. No chat or model prose is accepted as state. */
export function parseNativeObjective(text:string){
  if(text.length>1024)return {available:false as const,reason:"invalid"};
  const fields:Record<string,string>={};
  for(const token of text.trim().split(/\s+/)){
    const pair=/^([a-z][a-z0-9_]*)=([a-z0-9_.+-]+)$/.exec(token);
    if(!pair||Object.hasOwn(fields,pair[1]!))return {available:false as const,reason:"invalid"};
    fields[pair[1]!]=pair[2]!;
  }
  if(fields.format==="native-objective-v1"&&fields.unavailable==="1"&&Object.keys(fields).length===2)
    return {available:false as const,reason:"not_observed"};
  const parsed=Snapshot.safeParse(fields);
  if(!parsed.success)return {available:false as const,reason:"invalid"};
  const s=parsed.data,age=(s.read_ms-s.captured_ms+0x100000000)%0x100000000;
  if(s.quest_id===0&&s.commitment_id&&s.commitment_id!=="none")return {available:false as const,reason:"invalid"};
  if(age>5000)return {available:false as const,reason:"stale"};
  const activity=(allowed:boolean,checked:number)=>{
    const elapsed=(s.read_ms-checked+0x100000000)%0x100000000;
    return {state:!checked?"not_observed":elapsed>5000?"stale":allowed?"allowed":"blocked",
      age_ms:checked?elapsed:null};
  };
  return {available:true as const,age_ms:age,quest_id:s.quest_id,objective_index:s.objective_index,
    commitment_id:s.commitment_id&&s.commitment_id!=="none"?s.commitment_id:null,
    ownership_observed:s.commitment_id!==undefined,
    target_set:s.target_set,target_distance:s.target_set?s.target_distance:null,moving:s.moving,in_combat:s.in_combat,
    strategy_new_rpg:s.strategy_new_rpg,strategy_follow:s.strategy_follow,stuck_attempts:s.stuck_attempts,
    rendezvous:s.rendezvous_operation===undefined?null:{operation_id:s.rendezvous_operation,spawn_id:s.rendezvous_spawn!,
      state:s.rendezvous_state!,checked_age_ms:(s.read_ms-s.rendezvous_checked_ms!+0x100000000)%0x100000000,
      fresh:(s.read_ms-s.rendezvous_checked_ms!+0x100000000)%0x100000000<=5000,
      distance:s.rendezvous_distance!<0?null:s.rendezvous_distance!,command_authorized:false as const,
      meeting_verified:false as const,delivery_verified:false as const},
    reagent_runtime:s.reagent_lease===undefined?null:{lease_valid:s.reagent_lease,
      world_tick_max_ms:s.world_tick_max_ms,
      load_gate:s.world_tick_last_ms===undefined?null:{last_ms:s.world_tick_last_ms,p95_ms:s.world_tick_p95_ms,
        ready:s.world_tick_last_ms>0&&s.world_tick_p95_ms!>0&&s.world_tick_last_ms<=200&&s.world_tick_p95_ms!<=200},
      all:activity(s.activity_all!,s.activity_all_ms!),travel:activity(s.activity_travel!,s.activity_travel_ms!),
      detailed_move:activity(s.activity_move!,s.activity_move_ms!),command_authorized:false as const},
    travel:s.travel_set===undefined?null:{target_set:s.travel_set,forced:s.travel_forced,
      entry:s.travel_entry,distance:s.travel_set?s.travel_distance:null,strategy_enabled:s.strategy_travel},
    reagent_selection:s.reagent_selection===undefined?null:{
      result:(["not_observed","accepted","rejected"] as const)[s.reagent_selection],
      reason:s.reagent_reason && s.reagent_reason!=="none"?s.reagent_reason:null,
      age_ms:s.reagent_selection===0?null:(s.read_ms-s.reagent_selection_ms!+0x100000000)%0x100000000},
    summon_on_group:s.summon_on_group,completion_certified:false as const};
}
