// Core-dialect quest SQL for the continuous soul runtime.
//
// acore (AzerothCore 3.3.5): flat quest_template objective columns
// (RequiredNpcOrGo1-4/Count, RequiredItemCount1-6, QuestLevel), flat
// character_queststatus counters (mobcount1-4, itemcount1-6), creature.id1
// and quest_poi.id.
//
// forever (TrinityCore Classic 1.60): objectives live in
// world.quest_objectives (Type 0 creature, 1 item, 2 gameobject) with
// per-character progress in characters.character_queststatus_objectives
// (objective = StorageIndex), the quest-log level in
// world.quest_template_classic_level (fallback world.quest_classic_level),
// creature.id, and quest_poi joins quest_poi_points on Idx1. The world
// database also carries ~49k retail-derived quest_template rows; anything that
// lists quests to a soul is restricted to Classic quests (those with a Classic
// level row), matching what ObjectMgr gives a Classic level to.
//
// Downstream code reads one row shape. readHeldQuestRows() therefore folds
// Forever objectives back into the acore column names so the decision payload
// (eligible_quests, progress counters, kill-route hints) is identical.

import type { Pool, RowDataPacket } from "mysql2/promise";
import type { CoreDialectConfig } from "../core-dialect.ts";

const placeholders = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** Classic quest-log level, mirroring Player::GetQuestLevel's Classic branch. */
const foreverQuestLevel = "COALESCE(NULLIF(tcl.QuestLevel,0),qcl.QuestLevel,0)";
const foreverLevelJoins = (world: string, quest: string) =>
  `LEFT JOIN ${world}.quest_template_classic_level tcl ON tcl.ID=${quest}
    LEFT JOIN ${world}.quest_classic_level qcl ON qcl.ID=${quest}`;
/** Restricts a quest id to Classic content (has a Classic level row). */
export const foreverClassicQuestPredicate = (world: string, quest: string) =>
  `(EXISTS(SELECT 1 FROM ${world}.quest_template_classic_level cl WHERE cl.ID=${quest})
        OR EXISTS(SELECT 1 FROM ${world}.quest_classic_level ql WHERE ql.ID=${quest}))`;

export function heldQuestSql(d: CoreDialectConfig): string {
  const { world, characters } = d.schemas;
  if (d.dialect === "forever") {
    return `SELECT q.*,t.LogTitle title,t.LogDescription objectives,
      ${foreverQuestLevel} quest_level,
      (SELECT MIN(SQRT(POW(pnt.X-c.position_x,2)+POW(pnt.Y-c.position_y,2)))
       FROM ${world}.quest_poi poi JOIN ${world}.quest_poi_points pnt
         ON pnt.QuestID=poi.QuestID AND pnt.Idx1=poi.Idx1
       WHERE poi.QuestID=q.quest AND poi.ObjectiveIndex=-1 AND poi.MapID=c.map) reward_distance
    FROM soul_playerbot p
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
    JOIN ${characters}.character_queststatus q ON q.guid=p.character_guid AND q.status IN (1,3)
    JOIN ${characters}.characters c ON c.guid=q.guid AND c.online=1
    JOIN ${world}.quest_template t ON t.ID=q.quest
    ${foreverLevelJoins(world, "t.ID")}
    WHERE p.soul_id=?
    ORDER BY q.quest LIMIT 20`;
  }
  return `SELECT q.*,t.LogTitle title,t.LogDescription objectives,
      t.QuestLevel quest_level,
      (SELECT MIN(SQRT(POW(pnt.X-c.position_x,2)+POW(pnt.Y-c.position_y,2)))
       FROM ${world}.quest_poi poi JOIN ${world}.quest_poi_points pnt
         ON pnt.QuestID=poi.QuestID AND pnt.Idx1=poi.id
       WHERE poi.QuestID=q.quest AND poi.ObjectiveIndex=-1 AND poi.MapID=c.map) reward_distance,
      t.RequiredNpcOrGoCount1,t.RequiredNpcOrGoCount2,t.RequiredNpcOrGoCount3,t.RequiredNpcOrGoCount4,
      t.RequiredNpcOrGo1,t.RequiredNpcOrGo2,t.RequiredNpcOrGo3,t.RequiredNpcOrGo4,
      t.RequiredItemCount1,t.RequiredItemCount2,t.RequiredItemCount3,t.RequiredItemCount4,t.RequiredItemCount5,t.RequiredItemCount6
    FROM soul_playerbot p
    JOIN soul_native_runtime r ON r.singleton=1 AND r.boot_id=?
    JOIN ${characters}.character_queststatus q ON q.guid=p.character_guid AND q.status IN (1,3)
    JOIN ${characters}.characters c ON c.guid=q.guid AND c.online=1
    JOIN ${world}.quest_template t ON t.ID=q.quest
    WHERE p.soul_id=?
    ORDER BY q.quest LIMIT 20`;
}

/** Forever only: objective definitions plus this character's saved progress. */
export function foreverQuestObjectivesSql(d: CoreDialectConfig, questCount: number): string {
  const { world, characters } = d.schemas;
  return `SELECT o.QuestID quest,o.Type type,o.StorageIndex storage_index,o.ObjectID object_id,o.Amount amount,
      COALESCE(s.data,0) progress
    FROM ${world}.quest_objectives o
    LEFT JOIN ${characters}.character_queststatus_objectives s
      ON s.guid=? AND s.quest=o.QuestID AND s.objective=o.StorageIndex
    WHERE o.QuestID IN (${placeholders(questCount)}) AND o.Type IN (0,1,2) AND o.Amount>0
    ORDER BY o.QuestID,o.\`Order\`,o.StorageIndex,o.ID LIMIT 400`;
}

/**
 * Fold quest_objectives rows into the 3.3.5 column layout: creature (Type 0,
 * positive id) and gameobject (Type 2, negative id) objectives fill
 * RequiredNpcOrGo1-4 in objective order; item objectives (Type 1) fill
 * RequiredItemCount1-6. Saved progress fills mobcount/itemcount.
 */
export function foldForeverObjectives(held: Record<string, unknown>, objectives: Record<string, unknown>[]) {
  const row: Record<string, unknown> = { ...held };
  for (let slot = 1; slot <= 4; slot++) {
    row[`RequiredNpcOrGo${slot}`] = 0; row[`RequiredNpcOrGoCount${slot}`] = 0; row[`mobcount${slot}`] = 0;
  }
  for (let slot = 1; slot <= 6; slot++) { row[`RequiredItemCount${slot}`] = 0; row[`itemcount${slot}`] = 0; }
  let npc = 0, item = 0;
  for (const o of objectives) {
    if (Number(o.quest) !== Number(held.quest)) continue;
    const type = Number(o.type), id = Number(o.object_id), amount = Number(o.amount), progress = Number(o.progress ?? 0);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(amount) || amount <= 0) continue;
    if ((type === 0 || type === 2) && npc < 4) {
      npc++;
      row[`RequiredNpcOrGo${npc}`] = type === 0 ? id : -id;
      row[`RequiredNpcOrGoCount${npc}`] = amount;
      row[`mobcount${npc}`] = Number.isSafeInteger(progress) ? progress : 0;
    } else if (type === 1 && item < 6) {
      item++;
      row[`RequiredItemCount${item}`] = amount;
      row[`itemcount${item}`] = Number.isSafeInteger(progress) ? progress : 0;
    }
  }
  return row;
}

/** Held (in-log, status 1/3) quests in the acore row shape for either dialect. */
export async function readHeldQuestRows(db: Pick<Pool, "execute">, d: CoreDialectConfig,
  bootId: string, soulId: number): Promise<RowDataPacket[]> {
  const [held] = await db.execute<RowDataPacket[]>(heldQuestSql(d), [bootId, soulId]);
  if (d.dialect !== "forever" || !held.length) return held;
  const quests = [...new Set(held.map(row => Number(row.quest)).filter(q => Number.isSafeInteger(q) && q > 0))];
  if (!quests.length) return held;
  const [objectives] = await db.execute<RowDataPacket[]>(foreverQuestObjectivesSql(d, quests.length),
    [Number(held[0]!.guid), ...quests]);
  return held.map(row => foldForeverObjectives(row, objectives) as RowDataPacket);
}

export function offeredQuestSql(d: CoreDialectConfig, count: number): string {
  const { world } = d.schemas;
  if (d.dialect === "forever") {
    return `SELECT t.ID quest,0 status,
        t.LogTitle title,t.LogDescription objectives,${foreverQuestLevel} quest_level FROM ${world}.quest_template t
        ${foreverLevelJoins(world, "t.ID")}
        WHERE t.ID IN (${placeholders(count)}) ORDER BY t.ID LIMIT 20`;
  }
  return `SELECT ID quest,0 status,
        LogTitle title,LogDescription objectives,QuestLevel quest_level FROM ${world}.quest_template
        WHERE ID IN (${placeholders(count)}) ORDER BY ID LIMIT 20`;
}

export function killRouteHintSql(d: CoreDialectConfig, entryCount: number): string {
  const { world, characters } = d.schemas;
  const id = d.dialect === "forever" ? "id" : "id1";
  return `SELECT npc.${id} entry,
    MIN(SQRT(POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+
      POW(npc.position_z-c.position_z,2))) distance_yards
    FROM ${world}.creature npc JOIN ${characters}.characters c ON c.guid=? AND c.online=1
    WHERE npc.${id} IN (${placeholders(entryCount)}) AND npc.map=c.map
      AND npc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
      AND npc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
      AND POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+
        POW(npc.position_z-c.position_z,2)<=2250000
    GROUP BY npc.${id} LIMIT 80`;
}

const within1500 = (a: string) => `${a}.map=c.map AND ${a}.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
            AND ${a}.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
            AND POW(${a}.position_x-c.position_x,2)+POW(${a}.position_y-c.position_y,2)+POW(${a}.position_z-c.position_z,2)<=2250000`;

// Forever's world DB lacks the id/quest indexes the 3.3.5 world has on gameobject,
// *_questender and quest_objectives. Grouped derived tables are materialized
// once with an auto key instead of a full scan per candidate quest.
export function nearbyQuestHintSql(d: CoreDialectConfig, soulCount: number): string {
  const { world, characters } = d.schemas;
  if (d.dialect === "forever") {
    return `SELECT DISTINCT p.soul_id,t.ID quest
    FROM soul_playerbot p
    JOIN ${characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN ${world}.creature npc ON npc.map=c.map
      AND npc.position_x BETWEEN c.position_x-80 AND c.position_x+80
      AND npc.position_y BETWEEN c.position_y-80 AND c.position_y+80
      AND POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+POW(npc.position_z-c.position_z,2)<=6400
    JOIN ${world}.creature_queststarter starter ON starter.id=npc.id
    JOIN ${world}.quest_template t ON t.ID=starter.quest
    LEFT JOIN ${characters}.character_queststatus q ON q.guid=c.guid AND q.quest=t.ID
    LEFT JOIN ${characters}.character_queststatus_rewarded reward ON reward.guid=c.guid AND reward.quest=t.ID
    WHERE p.soul_id IN (${placeholders(soulCount)})
      AND (q.quest IS NULL OR q.status=0) AND reward.quest IS NULL
      AND ${foreverClassicQuestPredicate(world, "t.ID")}
      AND (EXISTS(SELECT 1 FROM ${world}.creature_questender ce JOIN ${world}.creature ec ON ec.id=ce.id
          WHERE ce.quest=t.ID AND ${within1500("ec")})
        OR EXISTS(SELECT 1 FROM (SELECT ge.quest,eg.map,eg.position_x,eg.position_y,eg.position_z
            FROM ${world}.gameobject_questender ge JOIN ${world}.gameobject eg ON eg.id=ge.id GROUP BY ge.quest,eg.guid) eg
          WHERE eg.quest=t.ID AND ${within1500("eg")}))
      AND NOT EXISTS(SELECT 1 FROM (SELECT QuestID,ObjectID FROM ${world}.quest_objectives
            WHERE Type=0 AND ObjectID>0 GROUP BY QuestID,ObjectID) ko WHERE ko.QuestID=t.ID
          AND NOT EXISTS(SELECT 1 FROM ${world}.creature kc WHERE kc.id=ko.ObjectID AND ${within1500("kc")}))
    ORDER BY p.soul_id,t.ID LIMIT 400`;
  }
  return `SELECT DISTINCT p.soul_id,t.ID quest
    FROM soul_playerbot p
    JOIN ${characters}.characters c ON c.guid=p.character_guid AND c.online=1
    JOIN ${world}.creature npc ON npc.map=c.map
      AND npc.position_x BETWEEN c.position_x-80 AND c.position_x+80
      AND npc.position_y BETWEEN c.position_y-80 AND c.position_y+80
      AND POW(npc.position_x-c.position_x,2)+POW(npc.position_y-c.position_y,2)+POW(npc.position_z-c.position_z,2)<=6400
    JOIN ${world}.creature_queststarter starter ON starter.id=npc.id1
    JOIN ${world}.quest_template t ON t.ID=starter.quest
    LEFT JOIN ${characters}.character_queststatus q ON q.guid=c.guid AND q.quest=t.ID
    LEFT JOIN ${characters}.character_queststatus_rewarded reward ON reward.guid=c.guid AND reward.quest=t.ID
    WHERE p.soul_id IN (${placeholders(soulCount)})
      AND (q.quest IS NULL OR q.status=0) AND reward.quest IS NULL
      AND (EXISTS(SELECT 1 FROM ${world}.creature_questender ce JOIN ${world}.creature ec ON ec.id1=ce.id
          WHERE ce.quest=t.ID AND ec.map=c.map AND ec.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
            AND ec.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
            AND POW(ec.position_x-c.position_x,2)+POW(ec.position_y-c.position_y,2)+POW(ec.position_z-c.position_z,2)<=2250000)
        OR EXISTS(SELECT 1 FROM ${world}.gameobject_questender ge JOIN ${world}.gameobject eg ON eg.id=ge.id
          WHERE ge.quest=t.ID AND eg.map=c.map AND eg.position_x BETWEEN c.position_x-1500 AND c.position_x+1500
            AND eg.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
            AND POW(eg.position_x-c.position_x,2)+POW(eg.position_y-c.position_y,2)+POW(eg.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo1<=0 OR EXISTS(SELECT 1 FROM ${world}.creature kc WHERE kc.id1=t.RequiredNpcOrGo1 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo2<=0 OR EXISTS(SELECT 1 FROM ${world}.creature kc WHERE kc.id1=t.RequiredNpcOrGo2 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo3<=0 OR EXISTS(SELECT 1 FROM ${world}.creature kc WHERE kc.id1=t.RequiredNpcOrGo3 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
      AND (t.RequiredNpcOrGo4<=0 OR EXISTS(SELECT 1 FROM ${world}.creature kc WHERE kc.id1=t.RequiredNpcOrGo4 AND kc.map=c.map
          AND kc.position_x BETWEEN c.position_x-1500 AND c.position_x+1500 AND kc.position_y BETWEEN c.position_y-1500 AND c.position_y+1500
          AND POW(kc.position_x-c.position_x,2)+POW(kc.position_y-c.position_y,2)+POW(kc.position_z-c.position_z,2)<=2250000))
    ORDER BY p.soul_id,t.ID LIMIT 400`;
}
