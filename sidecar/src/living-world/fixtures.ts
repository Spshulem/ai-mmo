import { generateSyntheticPlayerProfile } from "../living-population.ts";

// Stable synthetic-only fixtures; no live characters, locations or accounts.
export const fixtureProfile = generateSyntheticPlayerProfile(7, "living-world-test");
export const fixtureLocation = { map: 0, instance: 0, phase: 1, x: 1, y: 1, z: 1 };
export const fixtureClock = () => new Date("2026-09-04T19:00:00Z");
export function pairedProfiles() {
  return {
    helper: { ...fixtureProfile, helpfulness: 100, social_openness: 100, competitiveness: 0 },
    optimizer: { ...fixtureProfile, helpfulness: 0, social_openness: 0, competitiveness: 100 },
  };
}
