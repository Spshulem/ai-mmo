import {AuthorityRequestSchema,digest,type AuthorityRequest} from './authority.ts';

// This controls WHEN to ask, never WHAT to do. In particular it never reuses
// an accepted action: execution still requires a fresh one-shot native claim.
export function activityFingerprint(q:AuthorityRequest):string {
  return digest({character_guid:q.character_guid,player_guid:q.player_guid,
    channel:q.channel,snapshot:q.snapshot,context:q.context,options:q.options,
    economic_observation:q.economic_observation??null,
    // Observation time alone cannot bypass opportunity coalescing.
    collection_observation:q.collection_observation?{...q.collection_observation,observed_at_ms:0}:null,
    purchase_observation:q.purchase_observation?{...q.purchase_observation,observed_at_ms:0}:null,
    pickup_observation:q.pickup_observation?{...q.pickup_observation,observed_at_ms:0}:null});
}

export function activityAdmission(q:AuthorityRequest,
  recent:ReadonlyArray<{request_json:unknown;age_seconds:number}>):string|null {
  if(q.channel!=='activity')return null; // Human conversation is never coalesced here.
  const fingerprint=activityFingerprint(q);
  for(const row of recent){
    if(!Number.isFinite(row.age_seconds)||row.age_seconds<0)return 'activity_clock_unavailable';
    if(row.age_seconds<60)return 'activity_cooldown';
    if(row.age_seconds>=900)continue;
    let prior:unknown=row.request_json;
    try{if(typeof prior==='string')prior=JSON.parse(prior);}catch{return 'activity_history_unavailable';}
    const parsed=AuthorityRequestSchema.safeParse(prior);
    if(!parsed.success)return 'activity_history_unavailable';
    if(activityFingerprint(parsed.data)===fingerprint)return 'activity_already_considered';
  }
  return null;
}
