// Player economy over ".shop ..." / ".econ ...": property listings and sales,
// placeable-object deeds, placing/moving/rotating/picking up objects on owned
// land, and model-crafted commissions. Owners get daily yield by mail (checked
// on login and every 5 minutes); yield rolls hourly. Off unless
// AI_MMO_ECONOMY_ENABLED=1.
//
// Money moves in two steps: the engine debits (refusing if the player cannot
// cover it), then the sidecar records the sale and refunds if that fails.

import { featureRoutes } from "../feature-routes.ts";
import type { ActionBody, PlayerRef } from "../protocol.ts";
import { callRoute, type AdapterContext, type Controller } from "../runtime.ts";
import { worldView } from "../world-state.ts";

export const YIELD_TICK_MS = 60 * 60_000;
export const YIELD_DELIVERY_MS = 5 * 60_000;
const PLACEMENT_RADIUS = 25;
const ROTATE_STEP = Math.PI / 6;

export function economyEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.AI_MMO_ECONOMY_ENABLED === "1";
}

export function copperToString(copper: number): string {
  const c = Math.max(0, Math.floor(copper));
  const g = Math.floor(c / 10_000);
  const s = Math.floor((c % 10_000) / 100);
  if (g > 0) return `${g}g ${s}s`;
  if (s > 0) return `${s}s ${c % 100}c`;
  return `${c % 100}c`;
}

/** Flat commission price: 10 s per word, between 5 g and 50 g. */
export function commissionCost(request: string): number {
  const words = request.split(/\s+/).filter(Boolean).length;
  return Math.min(50 * 10_000, Math.max(5 * 10_000, words * 1_000));
}

export function rotateOrientation(current: number, direction: string): number {
  let o = current;
  if (direction === "left") o += ROTATE_STEP;
  else if (direction === "right") o -= ROTATE_STEP;
  else if (Number.isFinite(Number(direction))) o += (Number(direction) * Math.PI) / 180;
  const full = 2 * Math.PI;
  return ((o % full) + full) % full;
}

export const HELP_LINES = [
  "|cffffd700[Shop]|r Commands:",
  "  .shop list properties   - browse for-sale plots",
  "  .shop buy property #N   - buy plot N",
  "  .shop my properties     - list your plots + coords",
  "  .shop goto property #N  - teleport to your plot",
  "  .shop catalog [kind]    - browse buyable objects",
  "  .shop buy item #N       - buy a placement deed",
  "  .shop my deeds          - list unplaced deeds",
  "  .shop place item #N     - drop at your feet (on your land)",
  "  .shop my objects        - list placed objects",
  "  .shop rotate #N left|right|<deg>",
  "  .shop move #N           - relocate to your position",
  "  .shop pickup #N         - despawn + return deed",
  "  .shop commission <desc> - LLM-crafted item by mail",
];

export type ShopCommand =
  | { kind: "help" }
  | { kind: "list_properties" }
  | { kind: "my_properties" }
  | { kind: "goto_property"; id: number }
  | { kind: "buy_property"; id: number }
  | { kind: "catalog"; category: string }
  | { kind: "buy_item"; id: number }
  | { kind: "my_deeds" }
  | { kind: "place_item"; id: number }
  | { kind: "my_objects" }
  | { kind: "pickup"; id: number }
  | { kind: "rotate"; id: number; direction: string }
  | { kind: "move"; id: number }
  | { kind: "commission"; request: string };

/** Parse ".shop <rest>" / ".econ <rest>"; null when the text is not a shop command. */
export function parseShopCommand(text: string): ShopCommand | null {
  const m = text.trim().match(/^\.?(shop|econ)(?:\s+(.*))?$/i);
  if (!m) return null;
  const txt = (m[2] ?? "").trim();
  const low = txt.toLowerCase();
  const num = (re: RegExp) => {
    const hit = txt.match(re);
    return hit ? Number(hit[1]) : null;
  };
  if (low === "" || low === "help") return { kind: "help" };
  if (/list propert|real estate|land for sale|deeds for sale/.test(low)) return { kind: "list_properties" };
  if (["show my properties", "my properties", "my property", "show properties"].includes(low)) return { kind: "my_properties" };
  const gotoId = num(/(?:goto|tp|visit)\s+propert[yi]e?s?\s*#?(\d+)/i);
  if (gotoId != null) return { kind: "goto_property", id: gotoId };
  const buyProperty = num(/buy\s+propert[yi]e?s?\s*#?(\d+)/i);
  if (buyProperty != null) return { kind: "buy_property", id: buyProperty };
  const cat = low.match(/^catalog\s+(\w+)/)?.[1] ?? (low === "catalog" ? "" : null);
  if (cat != null) return { kind: "catalog", category: cat };
  const buyItem = num(/buy\s+item\s*#?(\d+)/i) ?? num(/buy\s+#(\d+)$/i);
  if (buyItem != null) return { kind: "buy_item", id: buyItem };
  if (["my deeds", "deeds", "inventory"].includes(low)) return { kind: "my_deeds" };
  const place = num(/place\s+item\s*#?(\d+)/i) ?? num(/^place\s+#?(\d+)$/i);
  if (place != null) return { kind: "place_item", id: place };
  if (["my objects", "placed", "list placed"].includes(low)) return { kind: "my_objects" };
  const pick = num(/pickup\s*#?(\d+)/i) ?? num(/remove\s*#?(\d+)/i);
  if (pick != null) return { kind: "pickup", id: pick };
  const rot = txt.match(/rotate\s*#?(\d+)\s+(\S+)/i);
  if (rot) return { kind: "rotate", id: Number(rot[1]), direction: rot[2]!.toLowerCase() };
  const move = num(/move\s*#?(\d+)/i);
  if (move != null) return { kind: "move", id: move };
  const commission = txt.match(/^commission\s+(.+)$/i);
  if (commission) return { kind: "commission", request: commission[1]! };
  return { kind: "help" };
}

interface Property { id: number; kind: string; name: string; zone: string; map: number; x: number; y: number; z: number; price_copper: number }
interface CatalogItem { id: number; gobj_entry: number; display_name: string; category: string; price_copper: number }
interface Deed { catalog_id: number; qty: number; display_name: string }
interface PlacedObject { id: number; gobj_entry: number; gobj_db_guid: number | null; display_name: string; category: string; map: number; x: number; y: number; z: number; o: number }

const underscore = (s: string) => (s || "?").replace(/ /g, "_");

async function get<T>(path: string): Promise<T | null> {
  const res = await callRoute<T>(featureRoutes.economy, path, null);
  return res.status === 200 ? res.json : null;
}

async function post<T = Record<string, unknown>>(path: string, body: unknown): Promise<{ ok: boolean; json: T | null }> {
  const res = await callRoute<T & { error?: string }>(featureRoutes.economy, path, body);
  return { ok: res.status >= 200 && res.status < 300 && !res.json?.error, json: res.json };
}

function say(ctx: AdapterContext, player: number, ...lines: string[]): void {
  for (const text of lines) ctx.emit({ kind: "player.message", player, text: text.slice(0, 500) });
}

/** Debit first; run `onPaid` only if the engine took the money. */
function charge(
  ctx: AdapterContext,
  player: number,
  copper: number,
  onShort: (ctx: AdapterContext, coinage: number) => void,
  onPaid: (bg: AdapterContext) => Promise<void>,
): void {
  ctx.emit({ kind: "player.money", player, delta_copper: -copper }, {
    onResult: async (result, next) => {
      if (!result.ok) {
        onShort(next, Number(result.data?.coinage ?? 0));
        return;
      }
      await onPaid(next);
    },
  });
}

function refund(ctx: AdapterContext, player: number, copper: number): void {
  ctx.emit({ kind: "player.money", player, delta_copper: copper });
}

async function nearestOwnedProperty(player: PlayerRef): Promise<number | null> {
  const owned = await get<{ properties: Property[] }>(`/owned?player_guid=${player.guid}`);
  let best: number | null = null;
  let bestDist = PLACEMENT_RADIUS * PLACEMENT_RADIUS;
  for (const p of owned?.properties ?? []) {
    const d = (Number(p.x) - player.x) ** 2 + (Number(p.y) - player.y) ** 2;
    if (Number(p.map) === player.map && d <= bestDist) {
      best = p.id;
      bestDist = d;
    }
  }
  return best;
}

async function fetchPlaced(player: number, id: number): Promise<PlacedObject | null> {
  const res = await get<{ objects: PlacedObject[] }>(`/objects?player_guid=${player}`);
  return res?.objects.find((o) => o.id === id) ?? null;
}

/** Spawn an object, then record its handle against the placement. */
function spawnAndRecord(
  ctx: AdapterContext,
  player: PlayerRef,
  placementId: number,
  spawn: Omit<Extract<ActionBody, { kind: "world.spawn_object" }>, "kind" | "near_player">,
  onSpawned: (ctx: AdapterContext) => void | Promise<void>,
  onFailed: (ctx: AdapterContext) => void,
): void {
  ctx.emit({ kind: "world.spawn_object", near_player: player.guid, ...spawn }, {
    onResult: async (result, next) => {
      if (!result.ok) {
        onFailed(next);
        return;
      }
      await post("/object/record-guid", { placement_id: placementId, gobj_db_guid: Number(result.data?.guid ?? 0) });
      await onSpawned(next);
    },
  });
}

async function handle(ctx: AdapterContext, player: PlayerRef, cmd: ShopCommand): Promise<void> {
  const r = { say: (...lines: string[]) => say(ctx, player.guid, ...lines) };
  switch (cmd.kind) {
    case "help":
      r.say(...HELP_LINES);
      return;
    case "list_properties": {
      const res = await get<{ properties: Property[] }>("/properties");
      if (!res) return r.say("[Realtor] Records aren't loading.");
      const list = res.properties.slice(0, 8);
      if (list.length === 0) {
        return r.say("[Realtor] No properties for sale right now. Check back later.", "[SHOP-LIST-START] kind=property count=0", "[SHOP-LIST-END]");
      }
      r.say(`[Realtor] ${list.length} properties for sale:`, `[SHOP-LIST-START] kind=property count=${list.length}`);
      for (const p of list) {
        r.say(
          `  #${p.id}  ${p.name} (${p.kind}) in ${p.zone} — ${copperToString(p.price_copper)}`,
          `[SHOP-LIST] kind=property id=${p.id} name=${underscore(p.name)} zone=${underscore(p.zone)} price=${p.price_copper}`,
        );
      }
      return r.say("[SHOP-LIST-END]", "[Realtor] (click rows in Estate panel to buy)");
    }
    case "buy_property": {
      const res = await get<{ properties: Property[] }>("/properties");
      const p = res?.properties.find((x) => x.id === cmd.id);
      if (!p) return r.say(`[Realtor] Property #${cmd.id} not found or already sold.`);
      const price = Number(p.price_copper);
      charge(ctx, player.guid, price,
        (next, coin) => say(next, player.guid, `[Realtor] You don't have enough. Asking ${copperToString(price)}, you have ${copperToString(coin)}.`),
        async (next) => {
          const sale = await post<{ property?: { name?: string } }>("/property/buy", {
            property_id: cmd.id, player_guid: player.guid, player_name: player.name,
          });
          if (!sale.ok) {
            refund(next, player.guid, price);
            return say(next, player.guid, "[Realtor] Sale failed. Coin refunded.");
          }
          say(next, player.guid, `[Realtor] Congratulations! '${sale.json?.property?.name ?? `#${cmd.id}`}' is yours. Yield will be mailed each day.`);
        });
      return;
    }
    case "my_properties": {
      const res = await get<{ properties: Property[] }>(`/owned?player_guid=${player.guid}`);
      if (!res) return r.say("[Foreman] No properties on file.");
      if (res.properties.length === 0) return r.say("[Foreman] You don't own any property yet. Whisper 'list properties'.");
      r.say(`[Foreman] Your properties (${res.properties.length}):`);
      for (const p of res.properties) {
        r.say(`  #${p.id}  ${p.name} (${p.kind}) — ${p.zone}  [${Math.round(p.x)}, ${Math.round(p.y)}]  whisper 'goto property #${p.id}'`);
      }
      return;
    }
    case "goto_property": {
      const res = await get<{ properties: Property[] }>(`/owned?player_guid=${player.guid}`);
      const p = res?.properties.find((x) => x.id === cmd.id);
      if (!p) return r.say(`[Foreman] You don't own property #${cmd.id}.`);
      ctx.emit({ kind: "player.teleport", player: player.guid, map: Number(p.map), x: Number(p.x), y: Number(p.y), z: Number(p.z), o: 0 });
      return r.say(`[Foreman] Welcome to '${p.name}'.`);
    }
    case "catalog": {
      const res = await get<{ items: CatalogItem[] }>(cmd.category ? `/catalog?category=${encodeURIComponent(cmd.category)}` : "/catalog");
      if (!res) return r.say("[Foreman] Catalog not loading.");
      const items = res.items.slice(0, 50);
      if (items.length === 0) return r.say("[Foreman] Nothing in that category.");
      r.say(`[Foreman] Catalog (${cmd.category || "all"}): ${items.length} items`, `[SHOP-LIST-START] kind=catalog count=${items.length}`);
      items.forEach((it, i) => {
        if (i < 12) r.say(`  #${it.id}  [${it.category}] ${it.display_name} — ${copperToString(it.price_copper)}`);
        r.say(`[SHOP-LIST] kind=catalog id=${it.id} name=${underscore(it.display_name)} category=${it.category || "?"} price=${it.price_copper}`);
      });
      return r.say("[SHOP-LIST-END]", "[Foreman] (click rows in browser to buy)");
    }
    case "buy_item": {
      const res = await get<{ items: CatalogItem[] }>("/catalog");
      const it = res?.items.find((x) => x.id === cmd.id);
      if (!it) return r.say(`[Foreman] Item #${cmd.id} not in catalog.`);
      const price = Number(it.price_copper);
      charge(ctx, player.guid, price,
        (next, coin) => say(next, player.guid, `[Foreman] '${it.display_name}' costs ${copperToString(price)}; you have ${copperToString(coin)}.`),
        async (next) => {
          const sale = await post("/deed/buy", { player_guid: player.guid, catalog_id: cmd.id, qty: 1 });
          if (!sale.ok) {
            refund(next, player.guid, price);
            return say(next, player.guid, "[Foreman] Purchase failed. Refunded.");
          }
          say(next, player.guid, `[Foreman] You bought a deed for '${it.display_name}'. Whisper 'place item #${cmd.id}' on your property to set it down.`);
        });
      return;
    }
    case "my_deeds": {
      const res = await get<{ deeds: Deed[] }>(`/deeds?player_guid=${player.guid}`);
      if (!res) return;
      if (res.deeds.length === 0) {
        return r.say("[Foreman] You have no deeds. Whisper 'catalog' to browse.", "[SHOP-LIST-START] kind=deed count=0", "[SHOP-LIST-END]");
      }
      r.say(`[Foreman] Your deeds (${res.deeds.length} kinds):`, `[SHOP-LIST-START] kind=deed count=${res.deeds.length}`);
      for (const d of res.deeds) {
        r.say(`  #${d.catalog_id}  ${d.display_name}  x${d.qty}`, `[SHOP-LIST] kind=deed id=${d.catalog_id} name=${underscore(d.display_name)} qty=${d.qty}`);
      }
      return r.say("[SHOP-LIST-END]");
    }
    case "place_item": {
      const propertyId = await nearestOwnedProperty(player);
      if (!propertyId) return r.say(`[Foreman] Stand within ${PLACEMENT_RADIUS}y of property you own to place items.`);
      const placed = await post<{ placement_id?: number; gobj_entry?: number; name?: string; error?: string }>("/object/place", {
        player_guid: player.guid, catalog_id: cmd.id, property_id: propertyId,
        map: player.map, x: player.x, y: player.y, z: player.z, o: player.o,
      });
      if (!placed.ok) return r.say(`[Foreman] ${placed.json?.error ?? "couldn't place"}`);
      const id = Number(placed.json?.placement_id ?? 0);
      const entry = Number(placed.json?.gobj_entry ?? 0);
      if (!entry) return;
      const name = placed.json?.name ?? "object";
      spawnAndRecord(ctx, player, id, { entry, map: player.map, x: player.x, y: player.y, z: player.z, o: player.o },
        (next) => say(next, player.guid, `[Foreman] Placed '${name}' (#${id}). 'rotate #${id} left/right', 'move #${id}', or 'pickup #${id}'.`),
        (next) => say(next, player.guid, "[Foreman] DB recorded but world spawn failed."));
      return;
    }
    case "my_objects": {
      const res = await get<{ objects: PlacedObject[] }>(`/objects?player_guid=${player.guid}`);
      if (!res) return;
      const objects = res.objects.slice(0, 15);
      r.say("[Foreman] Your placed objects:", "[SHOP-LIST-START] kind=object count=0");
      for (const o of objects) {
        r.say(`  #${o.id} [${o.category || "?"}] ${o.display_name || "?"}`, `[SHOP-LIST] kind=object id=${o.id} name=${underscore(o.display_name)}`);
      }
      r.say("[SHOP-LIST-END]");
      if (objects.length === 0) r.say("  (none)");
      return;
    }
    case "pickup": {
      const res = await post<{ gobj_db_guid?: number | null; error?: string }>("/object/pickup", { player_guid: player.guid, placement_id: cmd.id });
      if (!res.ok) return r.say(`[Foreman] ${res.json?.error ?? "couldn't pickup"}`);
      if (res.json?.gobj_db_guid) {
        ctx.emit({ kind: "world.despawn_object", near_player: player.guid, guid: Number(res.json.gobj_db_guid) });
      }
      return r.say("[Foreman] Picked up. Deed returned to inventory.");
    }
    case "rotate": {
      const po = await fetchPlaced(player.guid, cmd.id);
      if (!po) return r.say(`[Foreman] Object #${cmd.id} not found.`);
      const o = rotateOrientation(Number(po.o), cmd.direction);
      if (po.gobj_db_guid) ctx.emit({ kind: "world.despawn_object", near_player: player.guid, guid: Number(po.gobj_db_guid) });
      spawnAndRecord(ctx, player, po.id, { entry: po.gobj_entry, map: Number(po.map), x: Number(po.x), y: Number(po.y), z: Number(po.z), o },
        (next) => {
          void post("/object/update-pos", { player_guid: player.guid, placement_id: po.id, o });
          say(next, player.guid, `[Foreman] Rotated '${po.display_name}' to ${Math.round((o * 180) / Math.PI)}° (was ${Math.round((Number(po.o) * 180) / Math.PI)}°).`);
        },
        (next) => say(next, player.guid, "[Foreman] Couldn't respawn rotated object."));
      return;
    }
    case "move": {
      const po = await fetchPlaced(player.guid, cmd.id);
      if (!po) return r.say(`[Foreman] Object #${cmd.id} not found.`);
      const propertyId = await nearestOwnedProperty(player);
      if (!propertyId) return r.say(`[Foreman] Stand within ${PLACEMENT_RADIUS}y of an owned property to move objects.`);
      if (po.gobj_db_guid) ctx.emit({ kind: "world.despawn_object", near_player: player.guid, guid: Number(po.gobj_db_guid) });
      spawnAndRecord(ctx, player, po.id, { entry: po.gobj_entry, map: player.map, x: player.x, y: player.y, z: player.z, o: player.o },
        (next) => {
          void post("/object/update-pos", {
            player_guid: player.guid, placement_id: po.id, map: player.map,
            x: player.x, y: player.y, z: player.z, o: player.o, property_id: propertyId,
          });
          say(next, player.guid, `[Foreman] Moved '${po.display_name}' here.`);
        },
        (next) => say(next, player.guid, "[Foreman] Couldn't move object."));
      return;
    }
    case "commission": {
      const cost = commissionCost(cmd.request);
      charge(ctx, player.guid, cost,
        (next, coin) => say(next, player.guid, `[Crafter] Commission would cost ${copperToString(cost)}; you have ${copperToString(coin)}.`),
        async (next) => {
          const res = await post<{ name?: string }>("/commission", { player_guid: player.guid, request_text: cmd.request, cost_copper: cost });
          if (!res.ok) {
            refund(next, player.guid, cost);
            return say(next, player.guid, "[Crafter] Couldn't take commission. Coin refunded.");
          }
          say(next, player.guid, `[Crafter] Working on '${res.json?.name ?? "your item"}'. Ready in 60 minutes — delivered by mail.`);
        });
      return;
    }
  }
}

interface PendingYield { log_id: number; property_name: string; gold_earned: number }

/** Mail an owner everything owed; acknowledge only once the engine sent it. */
function deliverYield(ctx: AdapterContext, player: number): void {
  const inflight = ctx.state("yield-inflight", () => new Set<number>());
  if (inflight.has(player)) return;
  inflight.add(player);
  ctx.background("yield-delivery", async (bg) => {
    try {
      const res = await get<{ yields: PendingYield[] }>(`/yield/pending?owner_guid=${player}`);
      const yields = res?.yields ?? [];
      if (yields.length === 0) return;
      const total = yields.reduce((sum, y) => sum + Number(y.gold_earned || 0), 0);
      const names = yields.map((y) => y.property_name || "?");
      bg.emit({
        kind: "player.mail",
        player,
        subject: "Property Yield",
        body: `From your holdings (${names.join(", ")}):\n\n${names.join("\n  - ")}\n\nTotal: ${copperToString(total)}`.slice(0, 4000),
        copper: total,
      }, {
        onResult: async (result) => {
          if (result.ok) await post("/yield/ack", { log_ids: yields.map((y) => y.log_id) });
        },
      });
    } finally {
      inflight.delete(player);
    }
  });
}

export const economyController: Controller<"player.command" | "player.login" | "world.snapshot"> = {
  name: "economy",
  feature: "economy",
  kinds: ["player.command", "player.login", "world.snapshot"],
  async handle(ctx, event) {
    if (!economyEnabled()) {
      if (event.kind === "player.command" && !event.player.is_bot && parseShopCommand(event.text)) {
        say(ctx, event.player.guid, "[Shop] The player economy is turned off on this realm.");
      }
      return;
    }
    if (event.kind === "player.command") {
      const cmd = parseShopCommand(event.text);
      if (cmd && !event.player.is_bot) await handle(ctx, event.player, cmd);
      return;
    }
    if (event.kind === "player.login") {
      if (!event.player.is_bot) deliverYield(ctx, event.player.guid);
      return;
    }
    const timers = ctx.state("economy-timers", () => ({ tick: ctx.now() + YIELD_TICK_MS, delivery: ctx.now() + YIELD_DELIVERY_MS }));
    const now = ctx.now();
    if (now >= timers.tick) {
      timers.tick = now + YIELD_TICK_MS;
      ctx.background("yield-tick", async () => {
        await post("/tick", {});
      });
    }
    if (now >= timers.delivery) {
      timers.delivery = now + YIELD_DELIVERY_MS;
      for (const human of worldView(ctx).current.humans) deliverYield(ctx, human.guid);
    }
  },
};
