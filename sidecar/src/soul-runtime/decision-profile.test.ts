import { expect, test } from "bun:test";
import { readDecisionProfile } from "./decision-profile.ts";

const profile = { preferred_content_json: '["professions","pvp"]', preferred_roles_json: '["tank"]',
  skill_level: "experienced", social_openness: 40, helpfulness: 50, competitiveness: 68 };
const reader = (rows: unknown[]) => ({ execute: async (sql: string, args: unknown[]) => {
  expect(sql).toContain("FROM soul_player_profile WHERE soul_id=? LIMIT 1");
  expect(args).toEqual([7]);
  return [rows];
} }) as never;

test("decision context includes saved gameplay inclinations without private or fabricated identity", async () => {
  const result = await readDecisionProfile(reader([{ ...profile, generation_seed: "do-not-export",
    fictional_occupation: "unneeded identity", action: "queue_warsong" }]), 7);
  expect(result).toEqual({ source: "persisted_player_profile", preferred_content: ["professions", "pvp"],
    preferred_roles: ["tank"], skill_level: "experienced", social_openness: 40, helpfulness: 50, competitiveness: 68 });
  expect(result).not.toHaveProperty("action");
});

test("missing and invalid preferences stay unknown instead of generating replacement preferences", async () => {
  for (const rows of [[], [{ ...profile, preferred_content_json: "invalid" }],
    [{ ...profile, preferred_content_json: '["invented"]' }], [{ ...profile, competitiveness: 101 }]]) {
    expect(await readDecisionProfile(reader(rows), 7)).toBeNull();
  }
  expect((await readDecisionProfile(reader([{ ...profile, preferred_roles_json: ["healer"] }]), 7))?.preferred_roles)
    .toEqual(["healer"]);
});
