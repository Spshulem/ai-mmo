import {z} from 'zod';
import {resolveCoreDialect} from "../core-dialect.ts";
const CRAFTING_SKILL_IDS:readonly number[]=resolveCoreDialect().craftingSkillIds;
const id=z.number().int().positive().max(0xffffffff);
const version=z.number().int().nonnegative().safe();
const money=z.number().int().nonnegative().max(2147483647);
const time=z.number().int().positive().safe();
const identity=z.object({operation_id:z.string().uuid(),commitment_id:z.string().uuid(),boot_id:z.string().uuid(),
  expected_version:version,soul_id:id,character_guid:id,generation:version,trainer_guid:id,spell_id:id,
  skill_id:z.number().int().refine(n=>CRAFTING_SKILL_IDS.includes(n))});
export const CraftTrainingIntent=identity.extend({issued_ms:time,expires_ms:time,
  quoted_cost:money,max_cost:money,reserve_gold:money}).strict().refine(i=>
  i.expires_ms>i.issued_ms&&i.expires_ms-i.issued_ms<=30000&&i.quoted_cost<=i.max_cost);
export const CraftTrainingReceipt=identity.extend({format:z.literal('native-craft-training-v1'),
  observed_ms:time,attempted:z.boolean(),known_before:z.boolean(),learned:z.boolean(),
  quoted_cost:money,money_before:money,money_after:money}).strict();

/** Evidence check only. The settlement writer must authenticate the native
 * producer, verify the durable dispatch and recheck the live actor/commitment.
 * Neither a valid JSON body nor this result alone authorizes spending or replay.
 */
export function validateCraftTraining(intent:unknown,receipt:unknown,now=Date.now()){
  const i=CraftTrainingIntent.safeParse(intent),r=CraftTrainingReceipt.safeParse(receipt);
  const fail=(reason:string)=>({acknowledged:false as const,reason,completion_certified:false as const});
  if(!i.success||!r.success||!Number.isSafeInteger(now)||now<0)return fail('invalid');
  const request=i.data,ack=r.data;
  for(const key of ['operation_id','commitment_id','boot_id','expected_version','soul_id','character_guid','generation','trainer_guid','spell_id','skill_id'] as const)
    if(request[key]!==ack[key])return fail('identity_changed');
  if(now<request.issued_ms||now>=request.expires_ms||ack.observed_ms<request.issued_ms||
    ack.observed_ms>now||now-ack.observed_ms>5000)return fail('stale');
  if(!ack.attempted||ack.known_before||!ack.learned)return fail('learning_not_observed');
  if(ack.quoted_cost!==request.quoted_cost||ack.quoted_cost>request.max_cost||
    ack.money_after<request.reserve_gold||ack.money_before-ack.money_after!==ack.quoted_cost)
    return fail('payment_not_reconciled');
  return {acknowledged:true as const,spell_id:ack.spell_id,spent_copper:ack.quoted_cost,
    completion_certified:false as const};
}
