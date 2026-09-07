import { z } from "zod";

export interface LivingWorldConfig {enabled:boolean;execution:false;cohort:number[];nativeEvidence?:boolean}
export function livingWorldConfig(source: Record<string, string | undefined> = process.env):LivingWorldConfig {
  const enabled = z.enum(["0", "1"]).parse(source.LIVING_WORLD_ENABLED ?? "0") === "1";
  const execution = z.enum(["0", "1"]).parse(source.LIVING_WORLD_EXECUTION_ENABLED ?? "0") === "1";
  // Native commands remain inaccessible until the pinned capability gate lands.
  if (execution) throw new Error("living-world native execution is not certified; keep LIVING_WORLD_EXECUTION_ENABLED=0");
  const cohort = [...new Set((source.LIVING_WORLD_COHORT ?? "").split(",").filter(Boolean).map(v => z.coerce.number().int().positive().safe().parse(v.trim())))];
  if (cohort.length > 50 || (enabled && cohort.length === 0)) throw new Error("living-world requires an explicit cohort of 1–50 souls");
  const nativeEvidence=z.enum(["0","1"]).parse(source.LIVING_WORLD_NATIVE_EVIDENCE_ENABLED??"0")==="1";
  if(nativeEvidence&&!enabled)throw new Error("native evidence requires an enabled explicit living-world cohort");
  return { enabled, execution: false as const, cohort, nativeEvidence };
}
