// Port of lua/tests/native_activity_audit_test.lua: bounded rotating samples,
// PvP evidence only from map entry, and no private exceptions in the log.

import { expect, test } from "bun:test";
import { formatActivity, sampleActivity } from "./controllers/activity-audit.ts";

type Opt = { soul?: number | null; queue?: boolean; moving?: boolean; combat?: boolean; group?: boolean; map?: number; bg?: number; bgtype?: number; team?: number; level?: number; dead?: boolean };
const bot = (guid: number, o: Opt = {}) => ({
  kind: "bot" as const, guid, name: `B${guid}`, level: o.level ?? 55, race: 1, class: 1, map: o.map ?? 0, zone: 0,
  x: 0, y: 0, z: 0, o: 0, is_bot: true, team: o.team ?? 0, hp_pct: o.dead ? 0 : 100, mana_pct: 100,
  in_combat: !!o.combat, in_group: !!o.group, in_lfg: false, in_instance: false, moving: !!o.moving, role: "unknown" as const,
  alive: !o.dead, bg_queued: !!o.queue, bg_instance: o.bg ?? 0, bg_type: o.bgtype ?? 0,
});
const human = { kind: "human" as const, guid: 500, name: "H", level: 10, race: 1, class: 1, map: 0, zone: 0, x: 0, y: 0, z: 0, o: 0, is_bot: false };

test("counts, PvP map entry and Warsong instances", () => {
  const souls = new Map<number, number | null>([[1, 1], [2, 2], [3, 3], [4, null]]);
  const soul = (g: number) => souls.get(g) ?? null;
  const s = { cursor: 0 };
  let c = sampleActivity(s, [bot(1, { queue: true, moving: true }), bot(2, { map: 489, bg: 4, bgtype: 2, combat: true, group: true }),
    bot(3, { map: 489, bg: 4, bgtype: 2, team: 1 }), bot(4), human], soul);
  expect(c.souls).toBe(3); expect(c.queued).toBe(1); expect(c.in_pvp).toBe(2); expect(c.ws_instances).toBe(1);
  expect(c.ws_alliance).toBe(1); expect(c.ws_horde).toBe(1); expect(c.grouped).toBe(1);
  expect(c.humans).toBe(1); expect(c.bots_uncached).toBe(1);
  expect(c.bracket_alliance).toBe(2); expect(c.bracket_horde).toBe(1);
  c = sampleActivity({ cursor: 0 }, [bot(1, { bg: 4, bgtype: 2 }), bot(2, { map: 489 }), bot(3, { map: 559, bg: 5, bgtype: 6 })], soul);
  expect(c.in_pvp).toBe(1); // queued/assigned identifiers alone do not prove map entry
  expect(c.ws_instances).toBe(0);
});

test("a 3,000-body roster is covered incrementally; shrink and empty rosters are safe", () => {
  const many = Array.from({ length: 1201 }, (_, i) => bot(i + 1));
  let c = sampleActivity({ cursor: 0 }, many, (g) => g);
  expect(c.sampled).toBe(1200); expect(c.truncated).toBe(1);
  const roster = Array.from({ length: 3000 }, (_, i) => bot(i + 1));
  const seen = new Set<number>();
  const s = { cursor: 0 };
  for (let i = 0; i < 3; i++) {
    c = sampleActivity(s, roster, (g) => { seen.add(g); return g; });
    expect(c.sampled).toBe(1200);
  }
  expect(seen.size).toBe(3000);
  expect(sampleActivity(s, [roster[0]!], (g) => g).sampled).toBe(1);
  expect(sampleActivity(s, [], (g) => g).sampled).toBe(0);
});

test("the log line is sorted aggregate counts only", () => {
  const line = formatActivity(sampleActivity({ cursor: 0 }, [], () => null));
  expect(line.startsWith("[ai-mmo] native_activity_sample ")).toBe(true);
  expect(line).toContain("sampled=0");
  const fields = line.split(" ").slice(2);
  expect([...fields].sort()).toEqual(fields);
});
