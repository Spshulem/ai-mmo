import { z } from "zod";
import {RendezvousScopeSchema,type RendezvousScope} from './rendezvous.ts';
import {parseCoreDialect,resolveCoreDialect} from '../core-dialect.ts';

export interface LivingWorldConfig {enabled:boolean;execution:false;cohort:number[];nativeEvidence?:boolean;meetingRendezvous?:boolean;abandonmentTrialId?:string;cancellationTrialId?:string;cancellationRelease?:boolean;questRendezvous?:boolean;resumptionTrialId?:string;trainingTrialId?:string;purchaseTrialId?:string;productionTrialId?:string;materialTradeTrialId?:string;materialTradeCharactersSchema?:string;materialTradePriceCopper?:number;rendezvousScope?:RendezvousScope}
export function livingWorldConfig(source: Record<string, string | undefined> = process.env):LivingWorldConfig {
  const enabled = z.enum(["0", "1"]).parse(source.LIVING_WORLD_ENABLED ?? "0") === "1";
  const execution = z.enum(["0", "1"]).parse(source.LIVING_WORLD_EXECUTION_ENABLED ?? "0") === "1";
  // Native commands remain inaccessible until the pinned capability gate lands.
  if (execution) throw new Error("living-world native execution is not certified; keep LIVING_WORLD_EXECUTION_ENABLED=0");
  const cohort = [...new Set((source.LIVING_WORLD_COHORT ?? "").split(",").filter(Boolean).map(v => z.coerce.number().int().positive().safe().parse(v.trim())))];
  if (cohort.length > 50 || (enabled && cohort.length === 0)) throw new Error("living-world requires an explicit cohort of 1–50 souls");
  const nativeEvidence=z.enum(["0","1"]).parse(source.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED??"0")==="1";
  if(nativeEvidence&&!enabled)throw new Error("native evidence requires an enabled explicit living-world cohort");
  const meetingRendezvous=z.enum(['0','1']).parse(source.LIVING_WORLD_MEETING_RENDEZVOUS_ENABLED??'0')==='1';
  if(meetingRendezvous&&(!nativeEvidence||cohort.length<2))throw new Error('discovered meetings require native evidence and two enrolled souls');
  const abandonmentTrialId=source.LIVING_WORLD_QUEST_ABANDON_TRIAL_ID ? z.string().uuid().parse(source.LIVING_WORLD_QUEST_ABANDON_TRIAL_ID) : undefined;
  if(abandonmentTrialId&&(!nativeEvidence||source.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED==='1'))throw new Error("abandonment requires native evidence and disabled quest focus");
  const questRendezvous=z.enum(["0","1"]).parse(source.LIVING_WORLD_QUEST_RENDEZVOUS_ENABLED??"0")==="1";
  const cancellationTrialId=source.LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_QUEST_CANCELLATION_TRIAL_ID):undefined;
  if(cancellationTrialId&&!nativeEvidence)throw new Error("cancellation requires native evidence and an explicit cohort");
  if(cancellationTrialId&&abandonmentTrialId)throw new Error("choose one reconciliation trial at a time");
  const cancellationRelease=z.enum(["0","1"]).parse(source.LIVING_WORLD_QUEST_RELEASE_TRIAL_ENABLED??"0")==="1";
  if(cancellationRelease&&!cancellationTrialId)throw new Error("release requires an exact cancellation trial");
  const resumptionTrialId=source.LIVING_WORLD_QUEST_RESUME_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_QUEST_RESUME_TRIAL_ID):undefined;
  if(resumptionTrialId&&(!nativeEvidence||source.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED!=="1"||cancellationTrialId||abandonmentTrialId))throw new Error("resumption requires native quest focus and no reconciliation trial");
  if(questRendezvous&&(!nativeEvidence||source.LIVING_WORLD_QUEST_EXECUTION_TRIAL_ENABLED!=="1"))throw new Error("rendezvous requires native evidence and quest focus");
  const trainingTrialId=source.LIVING_WORLD_TRAINING_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_TRAINING_TRIAL_ID):undefined;
  if(trainingTrialId&&!nativeEvidence)throw new Error('training trial requires native evidence and an explicit cohort');
  const purchaseTrialId=source.LIVING_WORLD_PURCHASE_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_PURCHASE_TRIAL_ID):undefined;
  if(purchaseTrialId&&!nativeEvidence)throw new Error('purchase trial requires native evidence and an explicit cohort');
  const productionTrialId=source.LIVING_WORLD_PRODUCTION_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_PRODUCTION_TRIAL_ID):undefined;
  if(productionTrialId&&!nativeEvidence)throw new Error('crafting trial requires native evidence and an explicit cohort');
  const materialTradeTrialId=source.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID?z.string().uuid().parse(source.LIVING_WORLD_MATERIAL_TRADE_TRIAL_ID):undefined;
  // 3.3.5 names the characters schema explicitly. WoW Forever derives it from the core dialect (AI_MMO_CHARACTERS_DB,
  // default `characters`), so the shared .env's 3.3.5 value never reaches the Forever trade verifier.
  const charactersSchemaSource=source.LIVING_WORLD_MATERIAL_TRADE_CHARACTERS_SCHEMA||
    (parseCoreDialect(source.AI_MMO_CORE_DIALECT,'acore')==='forever'?resolveCoreDialect(source).schemas.characters:undefined);
  const materialTradeCharactersSchema=charactersSchemaSource?
    z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).parse(charactersSchemaSource):undefined;
  const materialTradePriceCopper=source.LIVING_WORLD_MATERIAL_TRADE_PRICE_COPPER?
    z.coerce.number().int().nonnegative().max(2147483647).parse(source.LIVING_WORLD_MATERIAL_TRADE_PRICE_COPPER):undefined;
  if(materialTradeTrialId&&(!nativeEvidence||cohort.length<2||!materialTradeCharactersSchema))throw new Error('material trade requires native evidence, two enrolled souls and an explicit character schema');
  let rendezvousScope:RendezvousScope|undefined;
  if(source.LIVING_WORLD_RENDEZVOUS_SCOPE){
    try{
      if(source.LIVING_WORLD_RENDEZVOUS_SCOPE.length>4096)throw new Error('oversize');
      rendezvousScope=RendezvousScopeSchema.parse(JSON.parse(source.LIVING_WORLD_RENDEZVOUS_SCOPE));
      if(!nativeEvidence||!cohort.includes(rendezvousScope.supplier.soul_id)||!cohort.includes(rendezvousScope.recipient.soul_id))
        throw new Error('scope');
    }catch{throw new Error('invalid rendezvous scope: require native evidence and two exact enrolled actors');}
  }
  return { enabled, execution: false as const, cohort, nativeEvidence, meetingRendezvous, abandonmentTrialId,cancellationTrialId,cancellationRelease,questRendezvous,resumptionTrialId,trainingTrialId,purchaseTrialId,productionTrialId,materialTradeTrialId,materialTradeCharactersSchema,materialTradePriceCopper,rendezvousScope };
}
