import mysql from "mysql2/promise";

type Bot = {
  soul_id: number; level: number; xp: number; map: number;
  position_x: number; position_y: number; position_z: number;
  rewarded: number; online: number;
};
type Member = Bot & { group_id: number; group_size: number; instance_id: number };
type Snapshot = { captured_at: string; members: Member[]; possibly_truncated: boolean };
type Baseline = { captured_at: string; metrics: { soul_baseline_private: Bot[] } };

// Endpoint evidence only: deliberately never labels proximity as following,
// XP as shared kills, membership as cooperation, or reward counts as joint quests.
export function compareGroups(before: Baseline, after: Snapshot) {
  const elapsed = Date.parse(after.captured_at) - Date.parse(before.captured_at);
  if (!Number.isFinite(elapsed) || elapsed <= 0 || elapsed > 2 * 3600000)
    throw new Error("Baseline must precede snapshot by at most two hours");
  const old = new Map(before.metrics.soul_baseline_private.map(b => [b.soul_id, b]));
  const groups = new Map<number, Member[]>();
  for (const member of after.members) {
    const rows = groups.get(member.group_id) ?? [];
    rows.push(member); groups.set(member.group_id, rows);
  }
  let completeBotGroups = 0, closePairs = 0, bothProgressed = 0, bothRewarded = 0;
  let missingBaseline = 0;
  for (const members of groups.values()) {
    if (members.some(m => Number(m.group_size) !== members.length)) continue;
    completeBotGroups++;
    if (members.length !== 2 || members.some(m => !m.online)) continue;
    const [a, b] = members as [Member, Member];
    const distance = Math.hypot(a.position_x-b.position_x, a.position_y-b.position_y, a.position_z-b.position_z);
    if (a.map === b.map && a.instance_id === b.instance_id && distance <= 60) closePairs++;
    const previous = members.map(m => old.get(m.soul_id));
    if (previous.some(p => !p)) { missingBaseline++; continue; }
    if (members.every((m, i) => m.level > previous[i]!.level ||
      (m.level === previous[i]!.level && m.xp > previous[i]!.xp))) bothProgressed++;
    if (members.every((m, i) => m.rewarded > previous[i]!.rewarded)) bothRewarded++;
  }
  return { from: before.captured_at, to: after.captured_at, complete_bot_groups: completeBotGroups,
    nearby_online_pairs: closePairs, pairs_with_both_progressed: bothProgressed,
    pairs_with_both_rewarded: bothRewarded, pairs_missing_baseline: missingBaseline,
    possibly_truncated: after.possibly_truncated,
    caveat: "Endpoint evidence only. Baseline may predate grouping. Follow ownership, shared objectives and joint completions remain unverified." };
}

if (import.meta.main) {
  try {
    if (process.argv[2] === "compare" && process.argv.length === 5) {
      console.log(JSON.stringify(compareGroups(await Bun.file(process.argv[3]!).json(), await Bun.file(process.argv[4]!).json())));
    } else if (process.argv[2] === "snapshot" && process.argv.length === 3) {
      // Output contains bot-only internal IDs/positions. Save privately, outside Git.
      const db = await mysql.createConnection({ host: process.env.MYSQL_HOST,
        user: process.env.MYSQL_USER || "root", password: process.env.MYSQL_PASSWORD,
        connectTimeout: 8000 });
      try {
        await db.query("SET SESSION MAX_EXECUTION_TIME=8000");
        const [rows] = await db.query(`SELECT p.soul_id,c.level,c.xp,c.map,c.instance_id,
          c.position_x,c.position_y,c.position_z,c.online,m.guid group_id,
          (SELECT COUNT(*) FROM acore_characters.group_member gm WHERE gm.guid=m.guid) group_size,
          (SELECT COUNT(*) FROM acore_characters.character_queststatus_rewarded q WHERE q.guid=c.guid) rewarded
          FROM acore_characters.group_member m
          JOIN ai_mmo.soul_playerbot p ON p.character_guid=m.memberGuid
          JOIN acore_characters.characters c ON c.guid=m.memberGuid
          JOIN acore_auth.account a ON a.id=c.account
          WHERE a.username REGEXP '^AIMSOULS[0-9]+$'
          ORDER BY m.guid,p.soul_id LIMIT 401`);
        const members = rows as Member[];
        console.log(JSON.stringify({ captured_at: new Date().toISOString(), members: members.slice(0,400), possibly_truncated: members.length>400 }));
      } finally { await db.end(); }
    } else throw new Error("Invalid arguments");
  } catch {
    // Never print connection configuration, raw DB errors or private input data.
    console.error("Group cooperation audit failed; evidence unavailable.");
    process.exitCode = 1;
  }
}
