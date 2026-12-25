import "./test-env.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { fixedCohortSize } from "./jev.ts";
import { summarizeNativeTime } from "./soul-runtime/native-time.ts";
import { dungeonPreparationOfferingEnabled } from "./soul-runtime/dungeon-offer.ts";
import { gatheringObservationCohort } from "./soul-runtime/continuous-life-route.ts";

const original = process.env.AI_MMO_FIXED_COHORT_SIZE;
afterEach(() => {
  if (original === undefined) delete process.env.AI_MMO_FIXED_COHORT_SIZE;
  else process.env.AI_MMO_FIXED_COHORT_SIZE = original;
});
const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const day = (cohort: number[]) => cohort.map(id => ({ soul_id: id, buckets: 1440, online_ms: 86400000, eligible_ms: 80000000,
  productive_ms: 3600000, casting_ms: 1800000, melee_ms: 1800000, first_ms: 0, last_ms: 86400000, discarded: 0 }));

describe("fixed cohort size", () => {
  test("defaults to 100 and accepts 1..100", () => {
    delete process.env.AI_MMO_FIXED_COHORT_SIZE;
    expect(fixedCohortSize()).toBe(100);
    process.env.AI_MMO_FIXED_COHORT_SIZE = "";
    expect(fixedCohortSize()).toBe(100);
    for (const v of ["1", "20", "100"]) { process.env.AI_MMO_FIXED_COHORT_SIZE = v; expect(fixedCohortSize()).toBe(Number(v)); }
  });
  test("rejects invalid sizes", () => {
    for (const v of ["0", "101", "-5", "20.5", "abc", " 20", "1e2"]) {
      process.env.AI_MMO_FIXED_COHORT_SIZE = v;
      expect(() => fixedCohortSize()).toThrow("fixed_cohort_size_invalid");
    }
  });
  test("a 20-soul cohort satisfies the exact-size gates and 100 no longer does", () => {
    process.env.AI_MMO_FIXED_COHORT_SIZE = "20";
    const flags = { AI_MMO_SOUL_DUNGEON_ENABLED: "1" };
    const config = { mode: "hybrid", samplePercent: 0, cohort: ids(20) };
    expect(dungeonPreparationOfferingEnabled(config, flags)).toBe(true);
    expect(dungeonPreparationOfferingEnabled({ ...config, cohort: ids(100) }, flags)).toBe(false);
    expect(dungeonPreparationOfferingEnabled({ ...config, samplePercent: 1 }, flags)).toBe(false);
    expect(dungeonPreparationOfferingEnabled({ ...config, cohort: [...ids(19), 1] }, flags)).toBe(false);
    expect(gatheringObservationCohort({ mode: "hybrid", cohort: ids(20) }).size).toBe(20);
    expect(gatheringObservationCohort({ mode: "hybrid", cohort: ids(100) }).size).toBe(0);
    const window = { cohort: ids(20), fromMs: 0, toMs: 86400000 };
    const full = summarizeNativeTime(day(ids(20)), window);
    expect(full.lifecycle_certified).toBe(true);
    expect(full.missing_witnesses).toEqual([]);
    const partial = summarizeNativeTime(day(ids(19)), window);
    expect(partial.lifecycle_certified).toBe(false);
    expect(partial.missing_witnesses).toContain("all_fixed100_time_coverage");
  });
  test("default 100 still requires 100 souls", () => {
    delete process.env.AI_MMO_FIXED_COHORT_SIZE;
    const flags = { AI_MMO_SOUL_DUNGEON_ENABLED: "1" };
    expect(dungeonPreparationOfferingEnabled({ mode: "hybrid", samplePercent: 0, cohort: ids(20) }, flags)).toBe(false);
    expect(dungeonPreparationOfferingEnabled({ mode: "hybrid", samplePercent: 0, cohort: ids(100) }, flags)).toBe(true);
    expect(summarizeNativeTime(day(ids(20)), { cohort: ids(20), fromMs: 0, toMs: 86400000 }).lifecycle_certified).toBe(false);
  });
});
