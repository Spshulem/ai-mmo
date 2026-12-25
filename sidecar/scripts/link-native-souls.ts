// Offline maintenance only: bind unused synthetic identities to engine-created
// characters. Never inserts/updates native characters, accounts or inventory.
import { pool, closePool } from "../src/db.ts";
import { ownedAccountNames, nativePersona, starterProgram } from "../src/living-world/native-cohort.ts";
import type { RowDataPacket } from "mysql2/promise";
const apply=Bun.argv.includes("--apply");
const prefix=process.env.PLAYERBOT_ACCOUNT_PREFIX ?? "aimsouls";
const accounts=ownedAccountNames(prefix,Number(process.env.PLAYERBOT_ACCOUNT_COUNT ?? 5));
const maxNew=Number(process.env.SOUL_LINK_MAX_NEW ?? 10);
if(!Number.isSafeInteger(maxNew)||maxNew<0||maxNew>3000) throw new Error("SOUL_LINK_MAX_NEW must be 0..3000");
if(apply&&process.env.SOUL_LINK_MAINTENANCE!=="world-stopped") throw new Error("stop worldserver before applying links");
const db=pool(), conn=await db.getConnection();
let lock=false;
try {
  const [locks]=await conn.query<RowDataPacket[]>("SELECT GET_LOCK('ai_mmo_population_scale_v1',0) acquired");
  if(Number(locks[0]?.acquired)!==1) throw new Error("another population operation is active");
  lock=true;
  await conn.beginTransaction();
  const marks=accounts.map(()=>"?").join(",");
  const [online]=await conn.query<RowDataPacket[]>("SELECT COUNT(*) n FROM acore_characters.characters WHERE online=1");
  if(apply&&Number(online[0]?.n)!==0) throw new Error("native characters are still online");
  const [privileged]=await conn.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM acore_auth.account_access x JOIN acore_auth.account a ON a.id=x.id WHERE a.username IN (${marks}) AND x.gmlevel>0`,accounts);
  if(Number(privileged[0]?.n)>0) throw new Error("bot account pool contains privileged accounts");
  const [broken]=await conn.query<RowDataPacket[]>(`SELECT COUNT(*) n FROM ai_mmo.soul_playerbot p LEFT JOIN acore_characters.characters c ON c.guid=p.character_guid WHERE c.guid IS NULL OR c.account<>p.account_id`);
  if(Number(broken[0]?.n)>0) throw new Error("repair inconsistent existing mappings before expansion");
  // Type 0 is an engine-created pool account not yet admitted at the current
  // population cap. Type 2 is the separate add-class pool and is excluded.
  const [bodies]=await conn.query<RowDataPacket[]>(`SELECT c.guid,c.account,c.name,c.race,c.class,c.gender,c.level,c.map,c.position_x,c.position_y FROM acore_characters.characters c JOIN acore_auth.account a ON a.id=c.account JOIN acore_playerbots.playerbots_account_type t ON t.account_id=a.id AND t.account_type IN (0,1) LEFT JOIN ai_mmo.soul_playerbot p ON p.character_guid=c.guid WHERE a.username IN (${marks}) AND p.soul_id IS NULL AND c.deleteDate IS NULL ORDER BY c.guid LIMIT ${maxNew}`,accounts);
  const [souls]=await conn.query<RowDataPacket[]>(`SELECT s.id,s.persona_json,pp.competitiveness FROM ai_mmo.soul s JOIN ai_mmo.soul_player_profile pp ON pp.soul_id=s.id LEFT JOIN ai_mmo.soul_playerbot p ON p.soul_id=s.id WHERE p.soul_id IS NULL AND s.creature_guid IS NULL AND s.is_adventurer=0 AND JSON_EXTRACT(s.persona_json,'$.generated_without_model')=true AND NOT EXISTS (SELECT 1 FROM ai_mmo.memory m WHERE m.soul_id=s.id) AND NOT EXISTS (SELECT 1 FROM ai_mmo.soul_program sp WHERE sp.soul_id=s.id) ORDER BY s.id LIMIT ${maxNew} FOR UPDATE`);
  if(souls.length<bodies.length) throw new Error("insufficient unused synthetic identities");
  const plan=bodies.map((b,i)=>({soul:souls[i]!,body:b,persona:nativePersona(typeof souls[i]!.persona_json==="string"?JSON.parse(souls[i]!.persona_json):souls[i]!.persona_json,{name:b.name,race:Number(b.race),class:Number(b.class),gender:Number(b.gender)}),program:starterProgram(Number(b.level),Number(souls[i]!.competitiveness))}));
  console.log(JSON.stringify({mode:apply?"apply":"dry-run",native_candidates:bodies.length,max_new:maxNew,links:plan.map(p=>({soul_id:p.soul.id,character_guid:p.body.guid,name:p.body.name}))}));
  if(apply) for(const p of plan) {
    const b=p.body;
    await conn.execute("INSERT INTO ai_mmo.soul_playerbot (soul_id,character_guid,account_id,race,class,level) VALUES (?,?,?,?,?,?)",[p.soul.id,b.guid,b.account,b.race,b.class,b.level]);
    await conn.execute("UPDATE ai_mmo.soul SET name=?,persona_json=CAST(? AS JSON),is_adventurer=1,is_playerbot=1,faction=?,map=?,spawn_zone='Native world' WHERE id=?",[b.name,JSON.stringify(p.persona),[2,5,6,8,10].includes(Number(b.race))?"horde":"alliance",b.map,p.soul.id]);
    await conn.execute("INSERT INTO ai_mmo.soul_program (soul_id,program_json,`trigger`,model) VALUES (?,CAST(? AS JSON),'native_binding','deterministic-profile-v1')",[p.soul.id,JSON.stringify(p.program)]);
  }
  if(apply) await conn.commit(); else await conn.rollback();
  console.log(JSON.stringify({linked:apply?plan.length:0,model_calls:0,native_character_writes:0}));
} catch(error) { await conn.rollback(); throw error; }
finally { if(lock) await conn.query("SELECT RELEASE_LOCK('ai_mmo_population_scale_v1')"); conn.release(); await closePool(); }
