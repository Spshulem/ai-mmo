import { expect, test } from "bun:test";
import { compareGroups } from "./audit-group-cooperation";
const bot = { soul_id: 1, level: 4, xp: 100, map: 1, instance_id: 0,
  position_x: 0, position_y: 0, position_z: 0, rewarded: 2, online: 1, group_id: 1, group_size: 2 };
const before = { captured_at: "2026-09-05T09:00:00Z", metrics: { soul_baseline_private: [bot, {...bot,soul_id:2}] } };
const after = { captured_at: "2026-09-05T10:00:00Z", members: [ {...bot,xp:110}, {...bot,soul_id:2,xp:120} ], possibly_truncated:false };
test("separates nearby membership and XP from quest completion", () => {
  const r=compareGroups(before,after);
  expect(r.complete_bot_groups).toBe(1); expect(r.nearby_online_pairs).toBe(1);
  expect(r.pairs_with_both_progressed).toBe(1); expect(r.pairs_with_both_rewarded).toBe(0);
});
test("incomplete or mixed group is not a complete bot group", () => {
  expect(compareGroups(before,{...after,members:after.members.slice(0,1)}).complete_bot_groups).toBe(0);
});
test("different instances do not count as proximity", () => {
  expect(compareGroups(before,{...after,members:[after.members[0]!,{...after.members[1]!,instance_id:1}]}).nearby_online_pairs).toBe(0);
});
test("missing baseline stays unknown and truncation is visible", () => {
  const r=compareGroups({...before,metrics:{soul_baseline_private:[]}}, {...after,possibly_truncated:true});
  expect(r.pairs_missing_baseline).toBe(1); expect(r.pairs_with_both_progressed).toBe(0);expect(r.possibly_truncated).toBe(true);
});
test("stale or future baseline fails closed", () => {
  expect(()=>compareGroups({...before,captured_at:"2026-09-04T09:00:00Z"},after)).toThrow();
  expect(()=>compareGroups({...before,captured_at:after.captured_at},after)).toThrow();
});
