import { describe, expect, test } from "bun:test";
import { fixtureProfile, fixtureLocation } from "./fixtures.ts";
import { livingWorldConfig } from "./config.ts";
import { chooseOpportunity, normalizePolicy } from "./policy.ts";
import { activePlayWindow } from "./sessions.ts";
import { canObserve, WorldEventSchema } from "./events.ts";

const profile = fixtureProfile;
const location = fixtureLocation;
describe("living world foundations", () => {
  test("configuration is opt-in and refuses premature execution", () => {
    expect(livingWorldConfig({}).enabled).toBe(false);
    expect(() => livingWorldConfig({ LIVING_WORLD_ENABLED: "yes" })).toThrow();
    expect(() => livingWorldConfig({ LIVING_WORLD_ENABLED: "1" })).toThrow();
    expect(() => livingWorldConfig({ LIVING_WORLD_EXECUTION_ENABLED: "1" })).toThrow();
    expect(livingWorldConfig({ LIVING_WORLD_ENABLED: "1", LIVING_WORLD_COHORT: "7,8" }).cohort).toEqual([7, 8]);
  });
  test("explicit playstyles change choices, demographics do not", () => {
    const helper = normalizePolicy({ ...profile, helpfulness: 100, social_openness: 100, competitiveness: 0 });
    const optimizer = normalizePolicy({ ...profile, helpfulness: 0, social_openness: 0, competitiveness: 100 });
    const opportunities = [
      { id: "help", content: "social" as const, minutes: 10, requiresHelp: true, eligible: true },
      { id: "quest", content: "questing" as const, minutes: 10, requiresHelp: false, eligible: true },
    ];
    expect(chooseOpportunity(helper, opportunities, 30)?.id).toBe("help");
    expect(chooseOpportunity(optimizer, opportunities, 30)?.id).toBe("quest");
    expect(normalizePolicy({ ...profile, fictional_region: "Elsewhere", age_band: "55_plus" })).toEqual(normalizePolicy(profile));
    expect(chooseOpportunity(helper, opportunities, 5)).toBeNull();
    expect(chooseOpportunity(helper, opportunities.map(o => ({ ...o, eligible: false })), 30)).toBeNull();
  });
  test("schedules preserve overnight windows and use elapsed duration", () => {
    const p = { ...profile, timezone_name: "America/New_York", play_schedule: [{ days: [5], start_hour: 23, duration_hours: 2 }] };
    const window = activePlayWindow(p, new Date("2026-09-05T04:00:00Z"), 0);
    expect(window?.startsAt).toBe("2026-09-05T03:00:00.000Z");
    expect(window?.endsAt).toBe("2026-09-05T05:00:00.000Z");
    expect(activePlayWindow(p, new Date("2026-09-05T05:00:00Z"), 0)).toBeNull();
  });
  test("fall-back chooses one first occurrence; a missing spring hour is skipped", () => {
    const p = { ...profile, timezone_name: "America/New_York", play_schedule: [{ days: [0], start_hour: 1, duration_hours: 2 }] };
    expect(activePlayWindow(p, new Date("2026-11-01T06:30:00Z"), 0)?.startsAt).toBe("2026-11-01T05:00:00.000Z");
    expect(activePlayWindow(p, new Date("2026-11-01T07:15:00Z"), 0)).toBeNull();
    expect(activePlayWindow({ ...p, play_schedule: [{ days: [0], start_hour: 2, duration_hours: 2 }] }, new Date("2026-03-08T07:30:00Z"), 0)).toBeNull();
    expect(() => activePlayWindow({ ...p, timezone_name: "invalid/zone" }, new Date())).toThrow();
  });
  test("jitter is stable across restart and bounded", () => {
    const p = { ...profile, timezone_name: "UTC", play_schedule: [{ days: [5], start_hour: 18, duration_hours: 2 }] };
    const now = new Date("2026-09-04T19:00:00Z");
    expect(activePlayWindow(p, now)).toEqual(activePlayWindow(structuredClone(p), now));
    expect(Date.parse(activePlayWindow(p, now)!.startsAt)).toBeLessThanOrEqual(Date.parse("2026-09-04T18:15:00Z"));
  });
  test("perception rejects private, stale, cross-instance and cross-phase events", () => {
    const event = WorldEventSchema.parse({
      event_id: "11111111-1111-4111-8111-111111111111", actor_soul_id: 7,
      occurred_at_ms: 100_000, location, audience: { kind: "say", recipients: [8] },
      kind: "speech", summary: "Anyone questing?",
    });
    const observer = { soulId: 8, location, capturedAtMs: 100_000 };
    expect(canObserve(event, observer, 100_001)).toBe(true);
    expect(canObserve(event, { ...observer, soulId: 9 }, 100_001)).toBe(false);
    expect(canObserve(event, { ...observer, location: { ...location, instance: 2 } }, 100_001)).toBe(false);
    expect(canObserve(event, { ...observer, location: { ...location, phase: 2 } }, 100_001)).toBe(false);
    expect(canObserve(event, observer, 140_000)).toBe(false);
    expect(canObserve({ ...event, audience: { kind: "whisper", recipients: [9] } }, observer, 100_001)).toBe(false);
    expect(canObserve({ ...event, occurred_at_ms: 110_000 }, observer, 100_001)).toBe(false);
    expect(WorldEventSchema.safeParse({ ...event, command: "arbitrary" }).success).toBe(false);
  });
});
