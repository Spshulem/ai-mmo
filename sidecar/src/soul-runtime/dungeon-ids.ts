// Dungeon ids the soul runtime's dungeon contract is pinned to, per core
// dialect. Both cores currently use Deadmines LFGDungeons id 6 on map 36;
// Forever reaches the instance through PlayerbotV2's finder instead of the
// 3.3.5 Dungeon Finder, but the catalog/observation ids stay dialect values.
import { resolveCoreDialect } from "../core-dialect.ts";

const deadmines = resolveCoreDialect().deadmines;
export const DEADMINES_LFG_DUNGEON_ID: number = deadmines.lfgDungeonId;
export const DEADMINES_MAP_ID: number = deadmines.mapId;
