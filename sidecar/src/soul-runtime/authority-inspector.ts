import type { Pool, RowDataPacket } from 'mysql2/promise';

/** Operator metadata only: never expose private messages, replies or reasons. */
export async function inspectAuthority(db:Pick<Pool,'execute'>,soulId:number) {
  const [rows]=await db.execute<RowDataPacket[]>(`SELECT decision_id,state,
    deadline<=NOW(3) expired,created_at,updated_at,
    JSON_UNQUOTE(JSON_EXTRACT(request_json,'$.channel')) channel,
    JSON_UNQUOTE(JSON_EXTRACT(request_json,'$.economic_observation.source')) decision_trigger,
    JSON_EXTRACT(request_json,'$.economic_observation.free_slots') observed_free_slots,
    JSON_EXTRACT(request_json,'$.economic_observation.bag_slots') observed_bag_slots,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.choice')) choice,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action')) action,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) dispatch_outcome,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.delivery_outcome')) delivery_outcome,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_phase')) pvp_phase,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_end_reason')) pvp_end_reason,
    JSON_EXTRACT(result_json,'$.pvp_instance') pvp_instance,
    JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.model')) model,
    JSON_EXTRACT(result_json,'$.tokens_in') tokens_in,
    JSON_EXTRACT(result_json,'$.tokens_out') tokens_out
    FROM soul_authority_decision WHERE soul_id=? ORDER BY created_at DESC,decision_id DESC LIMIT 30`,[soulId]);
  const keys=['decision_id','state','expired','created_at','updated_at','channel','choice','action',
    'dispatch_outcome','delivery_outcome','pvp_phase','pvp_end_reason','pvp_instance','model','tokens_in','tokens_out',
    'decision_trigger','observed_free_slots','observed_bag_slots'];
  return {coverage:'directed_chat_experimental',native_plan_authority:false,completion_certified:false,
    decisions:rows.map(row=>Object.fromEntries(keys.map(key=>[key,row[key]??null])))};
}
