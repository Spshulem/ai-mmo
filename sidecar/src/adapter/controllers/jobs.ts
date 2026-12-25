// Job emotes for soul creatures a human can see: a silent gesture every 20-40 s
// and an occupation line ("*kneads a lump of dough*") every 90-180 s. Lines come
// from the soul's model-written job_emotes, else a pool keyed off its subname.

import { featureRoutes } from "../feature-routes.ts";
import type { CreatureRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { creatureUnit } from "../soul-creatures.ts";
import { worldView } from "../world-state.ts";

const EMOTE_POOLS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["egg-seller", ["counts the eggs in her basket again", "wipes her hands on her apron and sighs", "stares down the road toward Westbrook, then looks away", "ties and unties the same knot of twine", "calls out a price to no one in particular"]],
  ["egg", ["counts the eggs in her basket again", "picks up a basket and sets it back down"]],
  ["smith", ["strikes a length of steel three times", "plunges hot iron into the trough", "examines a blade against the light", "wipes soot from his brow"]],
  ["bake", ["kneads a lump of dough", "dusts flour from her apron", "checks the oven and frowns", "slides a tray of pies onto the rack"]],
  ["pie", ["prods a crust with the back of a spoon", "wipes flour from her cheek", "tastes the filling and nods slowly"]],
  ["guard", ["scans the lane both ways", "rests a hand on his sword-hilt", "salutes a passing officer", "rolls his shoulders and groans"]],
  ["laborer", ["stretches his back with a wince", "rubs his hands together against the chill", "spits in the dirt and mutters", "checks his palms for splinters"]],
  ["pig", ["shoos a piglet back into the pen", "slings a half-empty bucket of slop", "scratches the side of an old sow"]],
  ["laundress", ["wrings water from a heavy cloth", "checks a line of hanging linen", "hauls a basket onto her hip"]],
  ["laundry", ["wrings water from a heavy cloth", "scrapes mud from a stained collar"]],
  ["seamstress", ["holds a length of cloth up to the light", "snaps a thread between her teeth", "pins a hem with quick, sure stabs"]],
  ["cooper", ["taps a cask-hoop tighter with a small mallet", "rolls an empty barrel a few feet and stops it", "inspects a stave for splits"]],
  ["mason", ["flexes his stiff hands and frowns", "draws a finger along an imagined line in the dust"]],
  ["loader", ["hefts a sack onto his shoulder and lowers it again", "tightens a rope around an unseen bundle"]],
  ["carter", ["checks an axle for play", "cinches a strap and tests it", "spits and shakes his head at the road"]],
  ["cart", ["checks the buckle on a harness", "looks under a cart and grunts"]],
  ["wheelwright", ["turns a wooden spoke between his hands", "rasps the edge of a felloe smooth"]],
  ["mule", ["murmurs to a tied mule and pats its neck", "checks a bridle's stitching"]],
  ["errand", ["glances about as if she's forgotten where she's going", "tightens her shawl and sets off, then doubles back"]],
  ["hen", ["shoos a hen out from underfoot", "scatters a handful of grain"]],
  ["messenger", ["unfolds and refolds a small note", "tugs at his collar and looks self-important"]],
  ["runner", ["tightens a strap on his shoe", "looks up the road, then back the way he came"]],
  ["matriarch", ["rests both hands on her hips and surveys the lane", "calls a name down the road and waits, listening"]],
  ["keeper", ["wipes her hands on her apron", "checks a small ledger and pockets it again"]],
  ["widow", ["folds and refolds her shawl", "looks toward the chapel and away again"]],
  ["grandmother", ["strips dry herbs into a small bowl", "rubs at a knuckle that aches in the cold"]],
  ["daughter", ["hums a half-remembered tune", "twirls a strand of hair around her finger"]],
  ["boy", ["kicks at a clod of dirt", "draws a stick along a fence rail"]],
  ["girl", ["hops absently from one foot to the other", "ties and unties her hair-ribbon"]],
];

const GENERIC_POOL = [
  "shakes their head at something only they can see",
  "shifts from one foot to the other and looks down the lane",
  "mutters something under their breath",
  "stretches and rolls their shoulders",
  "draws a circle in the dirt with their toe",
];

// One-shot animation ids shared by 3.3.5 and Classic: talk, point, use, wave,
// shrug, eat, yawn, stretch, work, laugh, applaud, drink, dance, raise fist.
const ANIMS_AT_HOME = [1, 25, 53, 16, 26, 53, 92, 131, 133];
const ANIMS_AT_WORK = [1, 25, 53, 273, 26, 53, 60, 14, 88];
const ANIMS_AT_SOCIAL = [1, 11, 16, 27, 71, 78, 92, 67, 1];
const ANIMS_GENERIC = [1, 25, 26, 53, 16, 131, 133, 14];

interface JobSchedule {
  nextGesture: number;
  nextLine: number;
  lastSeen: number;
}

function pick<T>(ctx: AdapterContext, items: readonly T[]): T {
  return items[Math.floor(ctx.random() * items.length)]!;
}

function between(ctx: AdapterContext, minMs: number, maxMs: number): number {
  return minMs + Math.floor(ctx.random() * (maxMs - minMs));
}

export function linePoolFor(subname: string): readonly string[] {
  const lower = subname.toLowerCase();
  if (!lower) return GENERIC_POOL;
  return EMOTE_POOLS.find(([key]) => lower.includes(key))?.[1] ?? GENERIC_POOL;
}

export function animPoolFor(soul: CreatureRef): readonly number[] {
  if (soul.home_x == null || soul.home_y == null) return ANIMS_GENERIC;
  const d = Math.hypot(soul.x - soul.home_x, soul.y - soul.home_y);
  if (d > 40) return ANIMS_AT_SOCIAL;
  if (d > 12) return ANIMS_AT_WORK;
  return ANIMS_AT_HOME;
}

/** Model-written job_emotes, fetched once per soul; null until known or if none. */
function modelLines(ctx: AdapterContext, guid: number): string[] | null {
  const cache = ctx.state("job-emote-lines", () => new Map<number, string[] | false | "pending">());
  const cached = cache.get(guid);
  if (cached === undefined) {
    cache.set(guid, "pending");
    ctx.background("soul-emotes", async () => {
      const res = await callRoute<{ emotes?: string[] }>(featureRoutes.soulEmotes, "/", { creature_guid: guid });
      const emotes = res.status >= 200 && res.status < 300 ? res.json?.emotes ?? [] : [];
      cache.set(guid, emotes.length > 0 ? emotes : false);
    });
    return null;
  }
  return Array.isArray(cached) ? cached : null;
}

const FORGET_AFTER_MS = 10 * 60_000;

export const jobsController: Controller<"world.snapshot"> = {
  name: "jobs",
  feature: "jobs",
  kinds: ["world.snapshot"],
  handle(ctx) {
    const schedules = ctx.state("job-schedules", () => new Map<number, JobSchedule>());
    const now = ctx.now();
    for (const soul of worldView(ctx).current.creatures) {
      let s = schedules.get(soul.guid);
      if (!s) {
        s = { nextGesture: now + between(ctx, 5_000, 20_000), nextLine: now + between(ctx, 15_000, 60_000), lastSeen: now };
        schedules.set(soul.guid, s);
      }
      s.lastSeen = now;
      const unit = creatureUnit(soul.guid);
      if (now >= s.nextGesture) {
        ctx.emit({ kind: "unit.emote", unit, emote_id: pick(ctx, animPoolFor(soul)) });
        s.nextGesture = now + between(ctx, 20_000, 40_000);
      }
      if (now >= s.nextLine) {
        const pool = modelLines(ctx, soul.guid) ?? linePoolFor(soul.subname);
        ctx.emit({ kind: "unit.emote", unit, emote_id: pick(ctx, animPoolFor(soul)) });
        ctx.emit({ kind: "unit.say", unit, text: `*${pick(ctx, pool)}*` });
        s.nextLine = now + between(ctx, 90_000, 180_000);
      }
    }
    for (const [guid, s] of schedules) {
      if (now - s.lastSeen > FORGET_AFTER_MS) schedules.delete(guid);
    }
  },
};
