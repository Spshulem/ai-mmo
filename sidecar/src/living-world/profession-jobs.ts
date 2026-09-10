import {z} from "zod";

const id=z.number().int().positive().max(0xffffffff);
const quantity=z.number().int().nonnegative().max(100000);
const units=z.object({item_id:id,count:quantity}).strict();
export const ProfessionSnapshotSchema=z.object({
  observed_ms:z.number().int().positive().safe(),
  skills:z.array(z.object({skill_id:id,rank:z.number().int().min(1).max(450)}).strict()).max(16),
  recipes:z.array(z.object({spell_id:id,skill_id:id,required_rank:z.number().int().min(1).max(450),
    output:units.refine(v=>v.count>0),reagents:z.array(units.refine(v=>v.count>0)).min(1).max(8)}).strict()).max(1000),
  // Available inventory excludes equipped, bound, banked or already escrowed items.
  inventory:z.array(units).max(256),reserves:z.array(units).max(256),
}).strict();
export const ProfessionDemandSchema=z.array(z.object({
  demand_id:z.string().uuid(),item_id:id,remaining:quantity,
  expires_ms:z.number().int().positive().safe(),
  // Self-replenishment shortages already deducted the owner's stock (including
  // banked stock). External demand has not credited this crafter's free output.
  inventory_already_credited:z.boolean().optional(),
}).strict()).max(100);

function unique<T>(values:T[],key:(v:T)=>number|string){
  if(new Set(values.map(key)).size!==values.length)throw new Error("ambiguous profession evidence");
}
/** Planning only. The native adapter must revalidate resources before executing.
 * No prices, skill gains, items, receipts or permission are invented here. */
export function planProfessionJob(rawSnapshot:unknown,rawDemand:unknown,preferredSkills:readonly number[],now=Date.now()){
  const snapshot=ProfessionSnapshotSchema.parse(rawSnapshot),demand=ProfessionDemandSchema.parse(rawDemand);
  const unavailable=(reason:string)=>({available:false as const,reason,command_authorized:false as const});
  if(!Number.isSafeInteger(now)||now-snapshot.observed_ms>30000||snapshot.observed_ms-now>5000)return unavailable("stale_capabilities");
  unique(snapshot.skills,v=>v.skill_id);unique(snapshot.recipes,v=>v.spell_id);
  unique(snapshot.inventory,v=>v.item_id);unique(snapshot.reserves,v=>v.item_id);unique(demand,v=>v.demand_id);
  for(const recipe of snapshot.recipes)unique(recipe.reagents,v=>v.item_id);
  const preferences=z.array(id).max(16).parse(preferredSkills);unique(preferences,v=>v);
  const skills=new Map(snapshot.skills.map(v=>[v.skill_id,v.rank]));
  const reserves=new Map(snapshot.reserves.map(v=>[v.item_id,v.count]));
  const free=new Map(snapshot.inventory.map(v=>[v.item_id,Math.max(0,v.count-(reserves.get(v.item_id)??0))]));
  // Existing output is useful work even when no recipe needs executing. Allocate
  // a planning-only stock budget once across demands; never offer the same units
  // to multiple recipients. Native trade still requires fresh bilateral consent.
  const supplyBudget=new Map(free);
  const supply_candidates=demand.filter(d=>!d.inventory_already_credited&&d.remaining>0&&d.expires_ms>now)
    .sort((a,b)=>a.expires_ms-b.expires_ms||a.demand_id.localeCompare(b.demand_id))
    .flatMap(d=>{
      // Match the selector and native stack-preparation limit. A large demand
      // remains open for later deliveries; do not emit an unusable oversized
      // offer or allocate its unoffered remainder away from other recipients.
      const count=Math.min(20,d.remaining,supplyBudget.get(d.item_id)??0);
      if(!count)return [];
      supplyBudget.set(d.item_id,(supplyBudget.get(d.item_id)??0)-count);
      return [{kind:'supply' as const,demand_id:d.demand_id,item_id:d.item_id,count,
        capabilities_observed_ms:snapshot.observed_ms,
        valid_until_ms:Math.min(d.expires_ms,snapshot.observed_ms+30000),
        command_authorized:false as const,completion_certified:false as const}];
    });
  const options=snapshot.recipes.flatMap(recipe=>{
    if((skills.get(recipe.skill_id)??0)<recipe.required_rank)return [];
    // Only whole native crafts, at most twenty at a time. Avoid overproduction
    // when the smallest native output already exceeds the outstanding request.
    return demand.filter(d=>d.item_id===recipe.output.item_id&&d.expires_ms>now).flatMap(d=>{
      const shortage=Math.max(0,d.remaining-(d.inventory_already_credited?0:(free.get(d.item_id)??0)));
      const wanted=Math.min(20,Math.floor(shortage/recipe.output.count));
      if(!wanted)return [];
      const batches=Math.min(wanted,...recipe.reagents.map(r=>Math.floor((free.get(r.item_id)??0)/r.count)));
      if(!batches)return [];
      return [{demand_id:d.demand_id,skill_id:recipe.skill_id,spell_id:recipe.spell_id,batches,
        consumes:recipe.reagents.map(r=>({item_id:r.item_id,count:r.count*batches})),
        expected_output:{item_id:recipe.output.item_id,count:recipe.output.count*batches},
        preference:preferences.includes(recipe.skill_id)?preferences.indexOf(recipe.skill_id):preferences.length,
        deadline:d.expires_ms}];
    });
  });
  options.sort((a,b)=>a.preference-b.preference||a.deadline-b.deadline||a.spell_id-b.spell_id||a.demand_id.localeCompare(b.demand_id));
  const selected=options[0];
  if(!selected){
    // Prerequisites are planning evidence, never authority to train, buy or gather.
    // An absent recipe means only that the supplied native catalog did not show it.
    const blocked_by=demand.filter(d=>d.remaining>0&&d.expires_ms>now).slice(0,16).map(d=>{
      const recipes=snapshot.recipes.filter(r=>r.output.item_id===d.item_id)
        .sort((a,b)=>{
          const rank=(skill:number)=>preferences.includes(skill)?preferences.indexOf(skill):preferences.length;
          return rank(a.skill_id)-rank(b.skill_id)||a.spell_id-b.spell_id;
        });
      const identity={demand_id:d.demand_id,item_id:d.item_id};
      const availableStock=d.inventory_already_credited?0:Math.min(d.remaining,free.get(d.item_id)??0);
      const shortage=d.remaining-availableStock;
      // Existing free output may supply demand without another craft. This is
      // only an opportunity: no transfer, reservation or fulfillment is implied.
      if(!shortage)return {...identity,reason:'existing_output_available' as const,available_count:availableStock};
      if(!recipes.length)return {...identity,reason:'recipe_not_observed' as const};
      const supported=recipes.filter(r=>(skills.get(r.skill_id)??0)>=r.required_rank);
      if(!supported.length)return {...identity,reason:'insufficient_observed_skill' as const,
        skill_id:recipes[0]!.skill_id,required_rank:recipes[0]!.required_rank};
      const recipe=supported.find(r=>r.output.count<=shortage);
      if(!recipe)return {...identity,reason:'native_batch_exceeds_demand' as const};
      return {...identity,reason:'missing_materials' as const,spell_id:recipe.spell_id,
        // Deficit for one complete craft, after reserves. No bank withdrawal,
        // synthetic stock or assumed trade is used to fill the gap.
        materials:recipe.reagents.map(r=>({item_id:r.item_id,count:Math.max(0,r.count-(free.get(r.item_id)??0))}))
          .filter(r=>r.count>0)};
    });
    return {...unavailable('no_supported_funded_demand'),blocked_by,supply_candidates};
  }
  const {preference,deadline,...job}=selected;
  return {available:true as const,kind:"craft" as const,...job,supply_candidates,capabilities_observed_ms:snapshot.observed_ms,
    valid_until_ms:Math.min(deadline,snapshot.observed_ms+30000),command_authorized:false as const,
    completion_certified:false as const};
}
