import {z} from 'zod';

const id=z.number().int().positive().max(0xffffffff);
const count=z.number().int().nonnegative().max(100000);
const revision=z.number().int().nonnegative().safe();
const time=z.number().int().positive().safe();
const identity=z.object({operation_id:z.string().uuid(),commitment_id:z.string().uuid(),
  boot_id:z.string().uuid(),soul_id:id,character_guid:id,generation:revision,
  expected_version:revision,spell_id:id,skill_id:id});
const input=z.object({item_id:id,count:count.refine(n=>n>0),reserve:count}).strict();
export const CraftProductionTerms=z.object({kind:z.literal('craft_production'),spell_id:id,skill_id:id,
  demand_id:z.string().uuid(),demand_version:revision.refine(n=>n>0),inputs:z.array(input).min(1).max(8),
  output:z.object({item_id:id,count:count.refine(n=>n>0)}).strict()}).strict();
export const CraftProductionIntent=identity.extend({issued_ms:time,expires_ms:time,
  demand_id:z.string().uuid(),demand_version:revision.refine(n=>n>0),
  // One actual cast: batch repetition needs distinct durable dispatches.
  inputs:z.array(input).min(1).max(8),
  output:z.object({item_id:id,count:count.refine(n=>n>0)}).strict(),
}).strict().refine(i=>i.expires_ms>i.issued_ms&&i.expires_ms-i.issued_ms<=30000
  &&new Set(i.inputs.map(r=>r.item_id)).size===i.inputs.length
  &&i.inputs.every(r=>r.item_id!==i.output.item_id));
export const CraftProductionReceipt=identity.extend({format:z.literal('native-craft-production-v1'),
  observed_ms:time,attempted:z.boolean(),cast_succeeded:z.boolean(),
  inputs:z.array(z.object({item_id:id,before:count,after:count}).strict()).min(1).max(8),
  output:z.object({item_id:id,before:count,after:count}).strict(),
  skill_before:z.number().int().min(1).max(450),skill_after:z.number().int().min(1).max(450),
}).strict();

/** Receipt validation only. The settlement authority must authenticate native
 * evidence and bind it to the reserved recipe, demand and durable one-shot
 * dispatch. Counts alone neither prove earned provenance nor authorize a cast.
 */
export function validateCraftProduction(rawIntent:unknown,rawReceipt:unknown,now=Date.now()){
  const parsed=CraftProductionIntent.safeParse(rawIntent),received=CraftProductionReceipt.safeParse(rawReceipt);
  const fail=(reason:string)=>({acknowledged:false as const,reason,completion_certified:false as const});
  if(!parsed.success||!received.success||!Number.isSafeInteger(now)||now<=0)return fail('invalid');
  const i=parsed.data,r=received.data;
  for(const key of ['operation_id','commitment_id','boot_id','soul_id','character_guid','generation',
    'expected_version','spell_id','skill_id'] as const)
    if(i[key]!==r[key])return fail('identity_changed');
  if(now<i.issued_ms||now>=i.expires_ms||r.observed_ms<i.issued_ms||r.observed_ms>now||now-r.observed_ms>5000)
    return fail('stale');
  if(!r.attempted||!r.cast_succeeded)return fail('cast_not_observed');
  if(r.inputs.length!==i.inputs.length||new Set(r.inputs.map(v=>v.item_id)).size!==r.inputs.length)
    return fail('inputs_not_reconciled');
  for(const expected of i.inputs){
    const actual=r.inputs.find(v=>v.item_id===expected.item_id);
    if(!actual||actual.before-actual.after!==expected.count||actual.after<expected.reserve)
      return fail('inputs_not_reconciled');
  }
  if(r.output.item_id!==i.output.item_id||r.output.after-r.output.before!==i.output.count)
    return fail('output_not_reconciled');
  // Pinned single-cast recipes may make no skill gain. Random-output and
  // multi-point skill recipes require explicit support, never guessed credit.
  if(r.skill_after<r.skill_before||r.skill_after-r.skill_before>1)return fail('skill_not_reconciled');
  return {acknowledged:true as const,spell_id:i.spell_id,produced:i.output,
    skill_gain:r.skill_after-r.skill_before,earned_provenance_verified:false as const,
    completion_certified:false as const};
}
