// Seed the property table from existing communities + zone_venue +
// adventurer-soul venues. Each soul-community gets ~1 property, plus
// each zone_venue (inn/plaza) becomes a property.
//
// LLM generates a 1-2 sentence flavorful description for each.

import { z } from "zod";
import { completeStructured } from "../src/llm.ts";
import { env } from "../src/env.ts";
import { pool, closePool } from "../src/db.ts";
import type { ResultSetHeader, RowDataPacket } from "mysql2";

interface CommunityRow extends RowDataPacket {
  id: number;
  name: string;
  kind: string;
  zone: string;
  description: string;
}

interface VenueRow extends RowDataPacket {
  id: number;
  zone: string;
  kind: string;
  name: string;
  map: number;
  x: number; y: number; z: number;
}

interface SoulCoordsRow extends RowDataPacket {
  community_name: string;
  zone: string;
  map: number;
  x: number; y: number; z: number;
}

const PropertyDescSchema = z.object({
  description: z.string().describe("2 short sentences. Period-appropriate WoW: WotLK fantasy. What kind of business + a hint of personality."),
  asking_price_silver: z.number().int().min(50).max(50000).describe("Asking price in silver coins. Inn = 5000-20000s, smithy = 3000-10000s, stall = 200-1000s, etc."),
  base_yield_copper_per_day: z.number().int().min(10).max(20000).describe("Daily passive income in copper before staffing"),
});

function kindFor(comm: CommunityRow): string {
  const lower = (comm.name + " " + comm.kind).toLowerCase();
  if (lower.includes("supper") || lower.includes("tavern") || lower.includes("drink")) return "tavern";
  if (lower.includes("smith")) return "smithy";
  if (lower.includes("teamster") || lower.includes("carter") || lower.includes("mill")) return "mill";
  if (lower.includes("watch") || lower.includes("levy")) return "inn";  // militia hq close to inn
  if (lower.includes("guild") || lower.includes("temple") || lower.includes("cathedral")) return "temple";
  if (lower.includes("family") || lower.includes("household") || lower.includes("row") || lower.includes("neighbor")) return "house";
  if (lower.includes("wash") || lower.includes("laundr")) return "shop";
  return "shop";
}

async function generateDescription(name: string, kind: string, zone: string, communityDesc: string) {
  const { parsed } = await completeStructured({
    model: env.MODEL_CHATTER,
    system: "You write short flavor descriptions for purchasable properties in a WoW: WotLK RP server.",
    user: [
      `Property name: ${name}`,
      `Kind: ${kind}`,
      `Zone: ${zone}`,
      `Community context: ${communityDesc.slice(0, 200)}`,
      ``,
      `Write a 1-2 sentence flavorful description of this property as a buyer would see it in a listing.`,
      `Then suggest a fair asking price in silver and a rough daily yield in copper.`,
    ].join("\n"),
    schema: PropertyDescSchema,
    schemaName: "property_desc",
    maxTokens: 200,
  });
  return parsed;
}

async function main() {
  const db = pool();

  // Fetch souls' rough coords by community (to anchor the property)
  const [coordRows] = await db.execute<SoulCoordsRow[]>(
    `SELECT c.name AS community_name, c.zone, ANY_VALUE(s.map) AS map,
            AVG(s.home_x) AS x, AVG(s.home_y) AS y, AVG(s.home_z) AS z
     FROM ai_mmo.community c
     LEFT JOIN ai_mmo.soul_community sc ON sc.community_id = c.id
     LEFT JOIN ai_mmo.soul s ON s.id = sc.soul_id
     GROUP BY c.id, c.name, c.zone`,
  );
  const coordsByCommunity = new Map<string, { map: number; x: number; y: number; z: number }>();
  for (const r of coordRows) {
    if (r.x != null) coordsByCommunity.set(r.community_name, { map: r.map, x: r.x, y: r.y, z: r.z });
  }

  // Communities → 1 property each
  const [comms] = await db.execute<CommunityRow[]>(
    `SELECT id, name, kind, zone, description FROM ai_mmo.community ORDER BY id`,
  );
  console.log(`generating ${comms.length} community properties...`);

  let madeFromCommunities = 0;
  for (const c of comms) {
    const k = kindFor(c);
    const propName = c.name;
    const coords = coordsByCommunity.get(c.name);
    if (!coords) continue;

    // Skip if a property with this name already exists
    const [exist] = await db.execute<RowDataPacket[]>(
      `SELECT id FROM ai_mmo.property WHERE name = ? LIMIT 1`,
      [propName],
    );
    if (exist[0]) continue;

    const desc = await generateDescription(propName, k, c.zone, c.description);
    const priceCopper = desc.asking_price_silver * 100;

    await db.execute<ResultSetHeader>(
      `INSERT INTO ai_mmo.property (kind, name, zone, description, map, x, y, z,
                                    owner_kind, owner_id, for_sale, price_copper, base_yield_copper)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'realm', NULL, TRUE, ?, ?)`,
      [k, propName, c.zone, desc.description, coords.map, coords.x, coords.y, coords.z,
       priceCopper, desc.base_yield_copper_per_day],
    );
    madeFromCommunities++;
    if (madeFromCommunities % 5 === 0) console.log(`  ${madeFromCommunities}/${comms.length}`);
  }

  // Zone venues → 1 property each (Lion's Pride, Gilded Rose, etc.)
  const [venues] = await db.execute<VenueRow[]>(
    `SELECT id, zone, kind, name, map, x, y, z FROM ai_mmo.zone_venue`,
  );
  console.log(`generating ${venues.length} zone-venue properties...`);
  let madeFromVenues = 0;
  for (const v of venues) {
    const [exist] = await db.execute<RowDataPacket[]>(
      `SELECT id FROM ai_mmo.property WHERE name = ? LIMIT 1`,
      [v.name],
    );
    if (exist[0]) continue;
    const k = v.kind === "plaza" ? "shop" : v.kind === "inn" ? "inn" : "shop";
    const desc = await generateDescription(v.name, k, v.zone,
      "the zone's central social hub");
    const priceCopper = desc.asking_price_silver * 100;
    await db.execute(
      `INSERT INTO ai_mmo.property (kind, name, zone, description, map, x, y, z,
                                    owner_kind, owner_id, for_sale, price_copper, base_yield_copper)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'realm', NULL, TRUE, ?, ?)`,
      [k, v.name, v.zone, desc.description, v.map, v.x, v.y, v.z,
       priceCopper, desc.base_yield_copper_per_day],
    );
    madeFromVenues++;
  }

  console.log();
  console.log(`Total: community=${madeFromCommunities}, venue=${madeFromVenues}`);
  await closePool();
}

main().catch((err) => {
  console.error("FAILED:", err);
  process.exit(1);
});
