import { z } from "zod";
const id = z.number().int().positive().safe();
export const LocationSchema = z.object({
  map: z.number().int().nonnegative(), instance: z.number().int().nonnegative(),
  phase: z.number().int().min(1).max(0xffffffff), x: z.number().finite(), y: z.number().finite(), z: z.number().finite(),
}).strict();
export const WorldEventSchema = z.object({
  event_id: z.string().uuid(), actor_soul_id: id,
  occurred_at_ms: z.number().int().nonnegative().safe(), location: LocationSchema,
  audience: z.object({ kind: z.enum(["say", "whisper", "party", "guild", "channel", "world"]), recipients: z.array(id).max(50) }).strict(),
  kind: z.enum(["speech", "quest", "combat", "group", "loot", "presence"]),
  summary: z.string().min(1).max(500),
}).strict();
export type WorldEvent = z.infer<typeof WorldEventSchema>;
export function canObserve(event: WorldEvent, observer: { soulId: number; location: z.infer<typeof LocationSchema>; capturedAtMs: number }, nowMs: number): boolean {
  if (![event.occurred_at_ms, observer.capturedAtMs].every(t => Number.isFinite(t) && nowMs - t <= 30_000 && t - nowMs <= 5_000)) return false;
  if (!event.audience.recipients.includes(observer.soulId)) return false;
  if (event.audience.kind === "say" || event.audience.kind === "world") {
    const a = event.location, b = observer.location;
    if (a.map !== b.map || a.instance !== b.instance || (a.phase & b.phase) === 0) return false;
    return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 40;
  }
  // Membership/whisper recipients must originate from the authenticated native
  // producer at event time. Proximity never expands a private audience.
  return true;
}
