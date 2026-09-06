import { SoulBehaviorProgramSchema } from "../types.ts";

export function ownedAccountNames(prefix: string, count: number): string[] {
  if (!/^[A-Za-z][A-Za-z0-9_]{2,20}$/.test(prefix)) throw new Error("invalid bot account prefix");
  if (!Number.isSafeInteger(count) || count < 1 || count > 120) throw new Error("account count must be 1..120");
  return Array.from({ length: count }, (_, i) => `${prefix.toUpperCase()}${i}`);
}
const races: Record<number, string> = { 1:"Human",2:"Orc",3:"Dwarf",4:"NightElf",5:"Undead",6:"Tauren",7:"Gnome",8:"Troll",10:"BloodElf",11:"Draenei" };
const classes: Record<number, string> = { 1:"warrior",2:"paladin",3:"hunter",4:"rogue",5:"priest",6:"deathknight",7:"shaman",8:"mage",9:"warlock",11:"druid" };
export function nativePersona(persona: Record<string, unknown>, body: { name:string; race:number; class:number; gender:number }) {
  if (!races[body.race] || !classes[body.class] || !/^[A-Za-z]{2,12}$/.test(body.name)) throw new Error("unsupported native body");
  return { ...persona, name: body.name, race:races[body.race], class:classes[body.class], gender:body.gender===1?"F":"M",
    location:{ stationary:false }, native_binding_version:"native-cohort-v1" };
}
export function starterProgram(level: number, competitiveness: number) {
  if (!Number.isInteger(level) || level<1 || level>80 || !Number.isFinite(competitiveness) || competitiveness<0 || competitiveness>100) throw new Error("invalid starter profile");
  return SoulBehaviorProgramSchema.parse({
    objective:{kind:level<80?"level_up":"explore",target_text:level<80?"Progress through native quests":"Explore and help groups",target_amount:level<80?Math.min(level+5,80):0,deadline_days:0},
    pb_strategies:{enable:["new rpg","quest","travel","loot","explore"],disable:[]},
    dispositions:{aggression:0.4+competitiveness/500,bravery:0.5},
    reactions:[{trigger:"on_low_hp",action:"flee_if_low_hp"}],
  });
}
