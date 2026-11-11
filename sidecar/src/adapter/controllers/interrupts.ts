// Interrupt-driven goal/intent check-ins (lua/scripts/soul_interrupts.lua on the
// 3.3.5 realm). The interrupts that script fires, with the same bodies and the
// same per-character 30 s cooldown, go to the /soul/checkin route in-process:
//
//   low_hp / low_mana  every 30 s from engine start, every player in world (humans and bots):
//                      HP < 35 % ("HP at N%"), else mana 0 < m < 20 % ("mana at N%")
//   died               ALE event 8 (killed by a creature): "killed by <creature>" | "killed by something"
//   level_up           ALE event 13: "now level N"
//   quest_done         ALE event 12, which is PLAYER_EVENT_ON_GIVE_XP: "quest #<xp amount>"
//
// The script's whisper hook is registered on ALE event 33 (enter combat), whose
// arguments carry no receiver, so it never fires; its group invite, bag full,
// attacked and other kinds are listed in its header but never fired either.
//
// 3.3.5 keeps the script, which is off (AI_MMO.ENABLE_LEGACY_INTERRUPTS = false in
// 00_bootstrap.lua) and never hands `interrupts` to the adapter. On Forever the
// controller is off unless AI_MMO_LEGACY_INTERRUPTS=1, the same default.

import { featureRoutes } from "../feature-routes.ts";
import { bootTimersHello, dueRuns } from "../boot-timers.ts";
import type { PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";

export const LOW_HP_THRESHOLD = 35;
export const LOW_MANA_THRESHOLD = 20;
export const INTERRUPT_COOLDOWN_S = 30;
export const POLL_MS = 30_000;
const TIMERS = "interrupts";

export function legacyInterruptsEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.AI_MMO_LEGACY_INTERRUPTS === "1";
}

export interface InterruptUnit {
  guid: number;
  level: number;
  hp_pct?: number;
  mana_pct?: number;
}

export type InterruptKind = "low_hp" | "low_mana" | "died" | "level_up" | "quest_done";

/** soul_interrupts.lua FireCheckin's body for a player (players have no DB spawn id, so no creature_guid). */
export function checkinBody(unit: InterruptUnit, kind: InterruptKind, context: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    interrupt: kind,
    interrupt_context: context,
    character_guid: unit.guid,
    level: unit.level,
  };
  if (unit.hp_pct !== undefined) body.hp_pct = unit.hp_pct;
  // `if mp and mp > 0 then body.mana_pct = mp end`
  if (unit.mana_pct !== undefined && unit.mana_pct > 0) body.mana_pct = unit.mana_pct;
  return body;
}

/** PeriodicPoll for one player: at most one interrupt (low_hp first; the cooldown then blocks low_mana). */
export function pollInterrupts(unit: InterruptUnit): Array<{ kind: InterruptKind; context: string }> {
  const out: Array<{ kind: InterruptKind; context: string }> = [];
  const hp = unit.hp_pct ?? 100;
  if (hp < LOW_HP_THRESHOLD) out.push({ kind: "low_hp", context: `HP at ${Math.floor(hp)}%` });
  const mp = unit.mana_pct ?? 100;
  if (mp < LOW_MANA_THRESHOLD && mp > 0) out.push({ kind: "low_mana", context: `mana at ${Math.floor(mp)}%` });
  return out;
}

function fire(ctx: AdapterContext, unit: InterruptUnit, kind: InterruptKind, context: string): boolean {
  // lastInterrupt[guid] = os.time() + INTERRUPT_COOLDOWN; os.time() is whole seconds.
  const next = ctx.state("interrupts-cooldown", () => new Map<number, number>());
  const now = Math.floor(ctx.now() / 1000);
  const allowed = next.get(unit.guid);
  if (allowed !== undefined && allowed > now) return false;
  next.set(unit.guid, now + INTERRUPT_COOLDOWN_S);
  const body = checkinBody(unit, kind, context);
  // The Lua posts and ignores the answer.
  ctx.background("interrupts", async () => {
    await callRoute(featureRoutes.soulCheckin, "/", body);
  });
  return true;
}

function unitOf(player: PlayerRef, vitals: { hp_pct?: number; mana_pct?: number }): InterruptUnit {
  return { guid: player.guid, level: player.level, hp_pct: vitals.hp_pct, mana_pct: vitals.mana_pct };
}

export const interruptsController: Controller<
  "adapter.hello" | "world.snapshot" | "player.killed_by_creature" | "player.level" | "player.give_xp"
> = {
  name: "interrupts",
  feature: "interrupts",
  kinds: ["adapter.hello", "world.snapshot", "player.killed_by_creature", "player.level", "player.give_xp"],
  handle(ctx, event) {
    const enabled = legacyInterruptsEnabled();
    if (event.kind === "adapter.hello") {
      bootTimersHello(ctx, TIMERS, event.boot_id);
      // RegisterPlayerEvent(12, ...): the Forever engine reports XP gains only while asked (and stops when not).
      if (ctx.core === "forever") ctx.emit({ kind: "interrupts.config", give_xp: enabled });
      return;
    }
    if (!enabled) return;
    switch (event.kind) {
      case "world.snapshot": {
        if (dueRuns(ctx, TIMERS, "poll", POLL_MS, 0) === 0) return;
        for (const p of [...event.humans, ...event.bots]) {
          const unit = unitOf(p, p);
          for (const hit of pollInterrupts(unit)) fire(ctx, unit, hit.kind, hit.context);
        }
        return;
      }
      case "player.killed_by_creature":
        fire(ctx, unitOf(event.player, event), "died", `killed by ${event.creature ? event.creature.name : "something"}`);
        return;
      case "player.level":
        fire(ctx, unitOf(event.player, event), "level_up", `now level ${event.player.level}`);
        return;
      case "player.give_xp":
        fire(ctx, unitOf(event.player, event), "quest_done", `quest #${event.amount}`);
        return;
    }
  },
};
