import { z } from "zod";

// Match the native fixed100 pilot's approved 10-19 bracket and idle instance.
export const WARSONG_PILOT_SNAPSHOT = /^\d+:\d+:[01]:1\d:\d+:0:\d+:\d+:\d+$/;

const u32 = z.number().int().nonnegative().max(0xffffffff);
const time = z.number().int().positive().safe();
/** Native scoreboard observation, not a queue receipt or permission to act. */
export const PvpNativeWitnessSchema = z.object({
  format: z.literal("native-warsong-score-v1"), boot_id: z.string().uuid(),
  actor_generation: z.number().int().nonnegative().safe(), native_generation: time,
  character_guid: u32.refine(n => n > 0), instance_id: u32.refine(n => n > 0), map_id: z.literal(489),
  observed_at_ms: time, match_elapsed_ms: u32,
  phase: z.enum(["entered", "completed"]), match_in_progress: z.boolean(),
  winner_pvp_team_id: z.union([z.literal(0), z.literal(1), z.literal(2)]).nullable().default(null),
  damage_done: u32, healing_done: u32, killing_blows: u32,
  evidence_source: z.literal("native_battleground_scoreboard"),
}).strict().refine(w => w.phase === "completed"
  ? !w.match_in_progress && w.winner_pvp_team_id !== null
  : w.winner_pvp_team_id === null, "terminal scoreboard phase mismatch");
export type PvpNativeWitness = z.infer<typeof PvpNativeWitnessSchema>;

function validateChain(entry: PvpNativeWitness, terminal: PvpNativeWitness) {
  if (entry.phase !== "entered" || terminal.phase !== "completed" || entry.boot_id !== terminal.boot_id ||
      entry.character_guid !== terminal.character_guid || entry.actor_generation !== terminal.actor_generation ||
      entry.native_generation !== terminal.native_generation || entry.instance_id !== terminal.instance_id ||
      entry.map_id !== terminal.map_id || entry.observed_at_ms >= terminal.observed_at_ms ||
      terminal.observed_at_ms-entry.observed_at_ms>3_600_000 || entry.match_elapsed_ms >= terminal.match_elapsed_ms ||
      entry.damage_done > terminal.damage_done || entry.healing_done > terminal.healing_done || entry.killing_blows > terminal.killing_blows)
    throw new Error("pvp_native_witness_chain");
}

export function validatePvpNativeWitness(raw: unknown, binding: {
  characterGuid: number; snapshot: string; instanceId: number; phase: string;
  createdAtMs: number; nowMs: number; bootId: string; bootStartedMs: number;
  actorGeneration: number; actorOnline: boolean; actorObservedMs: number;
}, prior?: unknown): PvpNativeWitness {
  const w = PvpNativeWitnessSchema.parse(raw);
  const parts = binding.snapshot.split(":");
  if (!WARSONG_PILOT_SNAPSHOT.test(binding.snapshot) ||
      Number(parts[0]) !== w.native_generation || Number(parts[1]) !== w.character_guid ||
      ![binding.createdAtMs,binding.nowMs,binding.bootStartedMs,binding.actorGeneration,binding.actorObservedMs]
        .every(Number.isSafeInteger) ||
      w.boot_id !== binding.bootId || binding.createdAtMs < binding.bootStartedMs ||
      w.character_guid !== binding.characterGuid || w.actor_generation !== binding.actorGeneration ||
      w.instance_id !== binding.instanceId || w.phase !== binding.phase || !binding.actorOnline ||
      binding.actorObservedMs > binding.nowMs || binding.nowMs - binding.actorObservedMs > 60_000 ||
      w.observed_at_ms < binding.createdAtMs || w.observed_at_ms > binding.nowMs ||
      binding.nowMs - w.observed_at_ms > 15_000 || w.observed_at_ms - binding.createdAtMs > 3_600_000)
    throw new Error("pvp_native_witness_binding");
  if (w.phase === "completed") {
    const entry = PvpNativeWitnessSchema.parse(prior);
    if (entry.observed_at_ms < binding.createdAtMs) throw new Error("pvp_native_witness_chain");
    validateChain(entry,w);
  }
  return w;
}

/** Recheck the stored chain; neither elapsed time nor a zero-score match is productive play. */
export function pvpScoreContribution(entryRaw: unknown, terminalRaw: unknown) {
  const entry = PvpNativeWitnessSchema.parse(entryRaw), terminal = PvpNativeWitnessSchema.parse(terminalRaw);
  // This validates historical immutable evidence only; it makes no claim that
  // the actor is still online or that this is permission for another match.
  validateChain(entry,terminal);
  return { damage_done: terminal.damage_done-entry.damage_done, healing_done: terminal.healing_done-entry.healing_done,
    killing_blows: terminal.killing_blows-entry.killing_blows,
    combat_participation_observed: terminal.damage_done>entry.damage_done || terminal.healing_done>entry.healing_done ||
      terminal.killing_blows>entry.killing_blows,
    productive_duration_certified: false, callout_to_action_certified: false };
}
