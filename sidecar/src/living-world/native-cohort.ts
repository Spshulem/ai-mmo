import { SoulBehaviorProgramSchema } from "../types.ts";
import { resolveCoreDialect, type CoreDialectConfig } from "../core-dialect.ts";

export function ownedAccountNames(prefix: string, count: number): string[] {
  if (!/^[A-Za-z][A-Za-z0-9_]{2,20}$/.test(prefix)) throw new Error("invalid bot account prefix");
  if (!Number.isSafeInteger(count) || count < 1 || count > 300) throw new Error("account count must be 1..300");
  return Array.from({ length: count }, (_, i) => `${prefix.toUpperCase()}${i}`);
}
export function nativePersona(persona: Record<string, unknown>, body: { name:string; race:number; class:number; gender:number },
  dialect: CoreDialectConfig = resolveCoreDialect()) {
  const races = dialect.personaRaceKeys, classes = dialect.personaClassKeys;
  if (!races[body.race] || !classes[body.class] || !/^[A-Za-z]{2,12}$/.test(body.name)) throw new Error("unsupported native body");
  return { ...persona, name: body.name, race:races[body.race], class:classes[body.class], gender:body.gender===1?"F":"M",
    location:{ stationary:false }, native_binding_version:"native-cohort-v1" };
}
export function starterProgram(level: number, competitiveness: number, dialect: CoreDialectConfig = resolveCoreDialect()) {
  const cap = dialect.maxLevel;
  if (!Number.isInteger(level) || level<1 || level>cap || !Number.isFinite(competitiveness) || competitiveness<0 || competitiveness>100) throw new Error("invalid starter profile");
  return SoulBehaviorProgramSchema.parse({
    objective:{kind:level<cap?"level_up":"explore",target_text:level<cap?"Progress through native quests":"Explore and help groups",target_amount:level<cap?Math.min(level+5,cap):0,deadline_days:0},
    pb_strategies:{enable:["quest","travel","loot","explore"],disable:["new rpg"]},
    dispositions:{aggression:0.4+competitiveness/500,bravery:0.5},
    reactions:[{trigger:"on_low_hp",action:"flee_if_low_hp"}],
  });
}
