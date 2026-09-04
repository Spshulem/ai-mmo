import { createHash } from "node:crypto";
import type { SyntheticPlayerProfile } from "../living-population.ts";

const formatters = new Map<string, Intl.DateTimeFormat>();
function civil(ms: number, timezone: string) {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    if (formatters.size < 128) formatters.set(timezone, formatter);
  }
  const p = Object.fromEntries(formatter.formatToParts(ms).map(part => [part.type, part.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
}
function utcStart(local: number, timezone: string): number | null {
  // Sample both offsets surrounding a transition; validate the actual civil
  // time. Ambiguous fall hours choose the first occurrence, missing hours skip.
  const offsets = new Set([-86_400_000, 0, 86_400_000].map(delta => civil(local + delta, timezone) - (local + delta)));
  return [...offsets].map(offset => local - offset).filter(ms => civil(ms, timezone) === local).sort((a, b) => a - b)[0] ?? null;
}
export function activePlayWindow(profile: SyntheticPlayerProfile, now: Date, maxJitterMinutes = 15) {
  if (!Number.isFinite(now.getTime()) || !Number.isInteger(maxJitterMinutes) || maxJitterMinutes < 0 || maxJitterMinutes > 60) throw new Error("invalid schedule clock/jitter");
  const localNow = new Date(civil(now.getTime(), profile.timezone_name));
  const windows: Array<{ key: string; startsAt: string; endsAt: string }> = [];
  for (const dayOffset of [-1, 0]) {
    const date = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() + dayOffset));
    for (const [index, window] of profile.play_schedule.entries()) {
      if (!window.days.includes(date.getUTCDay())) continue;
      const jitter = createHash("sha256").update(`${profile.generation_seed}:${date.toISOString()}:${index}`).digest().readUInt32BE(0) % (maxJitterMinutes + 1);
      const start = utcStart(date.getTime() + (window.start_hour * 60 + jitter) * 60_000, profile.timezone_name);
      if (start == null) continue;
      const end = start + window.duration_hours * 3_600_000;
      if (now.getTime() >= start && now.getTime() < end) windows.push({ key: `${index}:${start}`, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() });
    }
  }
  // Overlapping windows resolve deterministically; no extra login is implied.
  return windows.sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0] ?? null;
}
