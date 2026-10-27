import { describe, expect, test } from "bun:test";
import { createInspectorRoute } from "./routes/inspector.ts";
import { Hono } from "hono";
import { createSidecarAuthMiddleware } from "./security.ts";
import {payloadHash} from "./living-world/actions.ts";

function fakeDb() {
  const results = [
    [[{ event_type: "conversation.soul_reply", count: 3 }], []],
    [[{ total_souls: 1000, online_bodies: 80, simulated_count: 900, embodied_count: 20, hot_count: 80,
      player_like_count: 700, mixed_count: 220, character_rp_count: 80 }], []],
    [[{
      id: 1, name: "Beryl", spawn_zone: "Elwynn", primary_goal: "Find a group",
      persona_json: { temperament: "cautious", secret: "not exposed" },
      program_json: { objective: { kind: "quest", target_text: "Help at the abbey" }, dispositions: { bravery: 0.2 }, pb_strategies: { enable: ["quest"], disable: ["pvp"] } },
      compiled_at: "2026-08-17T00:00:00Z", model: "test", character_name: "Beryl",
      level: 10, online: 1, last_activity: "2026-08-17T01:00:00Z",
      profile_mode: "player_like", fictional_region: "US Midwest", age_band: "25_34",
      fictional_occupation: "teacher", life_context: "plays after work", chat_style: "brief",
      rp_intensity: 10, disclosure_label: "AI-controlled synthetic player",
      population_tier: "hot", admission_reason: "near_human", priority_score: 800,
    }], []],
    [[{
      event_id: "11111111-1111-4111-8111-111111111111", occurred_at: "2026-08-17T01:00:00Z",
      event_type: "conversation.soul_reply", source: "conversation", soul_id: 1,
      soul_name: "Beryl", player_present: 1, correlation_id: null, summary: "Beryl replied.",
      detail_json: { model: "test", reader_count: 8, actor_count: 4, moved: true,
        authorization: "Bearer secret", player_guid: 99, target_guid: 123 },
    }], []],
    [[{ hour: "2026-08-17T01:00:00Z", count: 3 }], []],
    [[{ scenario: "cross_session_memory", status: "pending", evidence_note: null, verified_at: null }], []],
    [[{ input_tokens: "1200", output_tokens: "300", estimated_cost_usd: "0.00060000" }], []],
  ];
  return { execute: async () => results.shift() ?? [[], []] };
}

describe("Soul Inspector", () => {
  test('purchase history requires authentication and distinguishes unavailable from empty',async()=>{
    let queries=0;
    const app=new Hono();app.use('*',createSidecarAuthMiddleware('test-internal-token'));
    app.route('/inspector',createInspectorRoute(()=>({execute:async(_sql:string,args:number[])=>{
      queries++;expect(args).toEqual([7]);return [[],[]];
    }}) as never));
    expect((await app.request('/inspector/api/purchases/7')).status).toBe(401);expect(queries).toBe(0);
    const headers={authorization:'Bearer test-internal-token'};
    expect((await app.request('/inspector/api/purchases/0',{headers})).status).toBe(400);
    const response=await app.request('/inspector/api/purchases/7',{headers});
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toMatchObject({available:true,soul_id:7,records:[],rejected_records:0,
      current_inventory_verified:false,completion_certified:false});
    const unavailable=createInspectorRoute(()=>({execute:async()=>{throw Error('offline');}}) as never);
    const failed=await unavailable.request('/api/purchases/7');
    expect(failed.status).toBe(503);expect(await failed.json()).toMatchObject({available:false,records:[]});
  });
  test("profession choices require authentication and expose only validated preference data",async()=>{
    const queries:unknown[][]=[];
    const app=new Hono();app.use("*",createSidecarAuthMiddleware("test-internal-token"));
    app.route("/inspector",createInspectorRoute(()=>({execute:async(...args:unknown[])=>{
      queries.push(args);return [[{version:2,skills_json:'[171,182]',updated_ms:1000,private_field:'hidden'}],[]];
    }}) as never));
    expect((await app.request('/inspector/api/profession-preferences/7')).status).toBe(401);
    expect(queries).toHaveLength(0);
    const headers={authorization:'Bearer test-internal-token'};
    expect((await app.request('/inspector/api/profession-preferences/0',{headers})).status).toBe(400);
    const response=await app.request('/inspector/api/profession-preferences/7',{headers});
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({available:true,soul_id:7,version:2,preferred_skills:[171,182],updated_ms:1000,
      source:'durable_preference',current_job_verified:false,completion_certified:false});
    expect(queries[0]![1]).toEqual([7]);
  });
  test("profession choices distinguish missing, explicit refusal and unavailable evidence",async()=>{
    for(const fixture of [null,[],[999],[171,171],'malformed']){
      const route=createInspectorRoute(()=>({execute:async()=>[fixture===null?[]:[{
        version:1,skills_json:fixture,updated_ms:1000}],[]]}) as never);
      const response=await route.request('/api/profession-preferences/7');
      const body=await response.json();
      if(fixture===null)expect(body).toEqual({available:false,reason:'not_initialized'});
      else if(Array.isArray(fixture)&&fixture.length===0)expect(body).toMatchObject({available:true,preferred_skills:[]});
      else {expect(response.status).toBe(503);expect(body).toEqual({available:false,reason:'unavailable'});}
    }
  });
  test("activity inspection is authenticated and never accepts a caller body or command",async()=>{
    const guids:number[]=[];
    const app=new Hono();
    app.use("*",createSidecarAuthMiddleware("test-internal-token"));
    app.route("/inspector",createInspectorRoute(()=>({execute:async()=>[[{character_guid:42}],[]]}) as never,
      undefined,async guid=>{guids.push(guid);return {available:false,reason:"disabled"};}));
    expect((await app.request("/inspector/api/native-activity/7")).status).toBe(401);
    expect(guids).toHaveLength(0);
    const headers={authorization:"Bearer test-internal-token"};
    expect((await app.request("/inspector/api/native-activity/0",{headers})).status).toBe(400);
    const response=await app.request("/inspector/api/native-activity/7?guid=999&command=reset",{headers});
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({soul_id:7,available:false,reason:"disabled"});
    expect(guids).toEqual([42]);
  });
  test("native objective requires authentication and an online durable mapping",async()=>{
    const queries:unknown[][]=[],guids:number[]=[];
    const app=new Hono();
    app.use("*",createSidecarAuthMiddleware("test-internal-token"));
    app.route("/inspector",createInspectorRoute(()=>({execute:async(...args:unknown[])=>{
      queries.push(args);return [[{character_guid:42}],[]];
    }}) as never,async guid=>{guids.push(guid);return {available:false,reason:"not_observed"};}));
    expect((await app.request("/inspector/api/native-objective/7")).status).toBe(401);
    expect(queries).toHaveLength(0);expect(guids).toHaveLength(0);
    const headers={authorization:"Bearer test-internal-token"};
    expect((await app.request("/inspector/api/native-objective/0",{headers})).status).toBe(400);
    expect(queries).toHaveLength(0);
    const response=await app.request("/inspector/api/native-objective/7?guid=999&command=reset",{headers});
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({soul_id:7,available:false,reason:"not_observed"});
    expect(guids).toEqual([42]);expect(queries[0]![1]).toEqual([7]);
    expect(String(queries[0]![0])).toContain("ch.online=1");
  });
  test("missing mapping and database failures never contact native transport or leak details",async()=>{
    for(const failed of [false,true]){
      let calls=0;
      const route=createInspectorRoute(()=>({execute:async()=>{
        if(failed)throw Error("private connection details");return [[],[]];
      }}) as never,async()=>{calls++;return {available:false,reason:"disabled"};});
      const response=await route.request("/api/native-objective/7");
      expect(response.status).toBe(failed?503:404);expect(calls).toBe(0);
      expect(await response.json()).toEqual({available:false,reason:failed?"unavailable":"unmapped_or_offline"});
    }
  });
  test("projects only integrity-checked native credit and omits body/session details",async()=>{
    const id="11111111-1111-4111-8111-111111111111";
    const evidence={format:"native-quest-commitment-v1",event_id:id,boot_id:id,commitment_id:id,
      terms_hash:"a".repeat(64),expected_version:4,actor_soul_id:7,occurred_at_ms:1000,quest_id:12,kind:"progress",
      members:[7,8].map(soul_id=>({soul_id,character_guid:soul_id*10,generation:1,is_bot:true,in_world:true,map:0,
        instance:0,phase:1,x:2,y:3,z:4,group_id:50,quest_status:"incomplete",decision:"none",objective_counts:[{entry:123,count:0}]}))};
    const row={commitment_id:id,state:"executing",version:5,deadline_ms:2000,participants:2,accepted:2,reserved:2,
      progress_json:evidence,progress_hash:payloadHash(evidence)};
    const route=createInspectorRoute(()=>({execute:async()=>[[row,{...row,progress_hash:"invalid"}],[]]}) as never);
    const response=await route.request('/api/commitments');
    const body=await response.json() as any;
    expect(body.commitments[0].progress).toMatchObject({quest_id:12,source:"native_quest_credit",contribution_certified:false});
    expect(body.commitments[0].progress.participants[0].objective_counts).toEqual([{entry:123,count:0}]);
    expect(body.commitments[1].progress).toBeNull();
    for(const privateField of ['character_guid','generation','boot_id','terms_hash','progress_json'])expect(JSON.stringify(body)).not.toContain(privateField);
  });
  test("commitment projection is authenticated, bounded and excludes source payloads", async () => {
    const queries: unknown[][] = [];
    const app = new Hono();
    app.use("*", createSidecarAuthMiddleware("test-internal-token"));
    app.route("/inspector", createInspectorRoute(() => ({execute: async (...args: unknown[]) => {
      queries.push(args);
      return [Array.from({length: 11}, (_, i) => ({commitment_id: String(i), state: "proposed", version: 0,
        deadline_ms: "900000", updated_at: "2026-09-07T00:00:00Z", participants: "2", accepted: "0", reserved: "0",
        proposal_json: {private_text: "must not leak"}, character_guid: 12})), []];
    }}) as never));
    expect((await app.request("/inspector/api/commitments")).status).toBe(401);
    expect(queries).toHaveLength(0);
    const headers = {authorization: "Bearer test-internal-token"};
    const response = await app.request("/inspector/api/commitments?limit=10&hours=24", {headers});
    const body = await response.json() as any;
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body.available).toBe(true); expect(body.truncated).toBe(true);
    expect(body.commitments).toHaveLength(10);
    expect(body.commitments[0]).toMatchObject({state: "proposed", participants: 2, accepted_participants: 0, reserved_participants: 0});
    expect(JSON.stringify(body)).not.toContain("must not leak");
    expect(JSON.stringify(body)).not.toContain("character_guid");
    expect(String(queries[0]![0])).toContain("LIMIT 11");
    expect(queries[0]![1]).toEqual([-24]);
    expect((await app.request("/inspector/api/commitments?limit=999999", {headers})).status).toBe(400);
    expect(queries).toHaveLength(1);
  });

  test("missing commitment evidence is unavailable, never a fabricated empty success", async () => {
    const route = createInspectorRoute(() => ({execute: async () => {throw Error("private database configuration");}}) as never);
    const response = await route.request("/api/commitments");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({available: false, error: "commitment_evidence_unavailable"});
  });

  test("meeting purpose is integrity checked and never certifies delivery", async () => {
    const id="11111111-1111-4111-8111-111111111111";
    const proposal={commitment_id:id,source_event_id:id,participants:[7,8],deadline_ms:2000,
      terms:{kind:"rendezvous",supplier_soul_id:7,recipient_soul_id:8,craft_operation_id:id,demand_id:id,
        item_id:41510,count:1,meeting:{spawn_id:999,map_id:571,phase_mask:1,x:123.456,y:0,z:402.97198486328125}}};
    const rounded=structuredClone(proposal);rounded.terms.meeting.z=402.9719848632813;
    const row={commitment_id:id,state:"fulfilled",version:4,deadline_ms:2000,participants:2,accepted:2,reserved:0,
      proposal_json:rounded,proposal_exact_text:JSON.stringify(proposal),proposal_hash:payloadHash(proposal)};
    const route=createInspectorRoute(()=>({execute:async()=>[[row,{...row,proposal_hash:"bad"},
      {...row,commitment_id:"22222222-2222-4222-8222-222222222222"},
      {...row,proposal_exact_text:null},{...row,proposal_exact_text:JSON.stringify(rounded)}],[]]}) as never);
    const response=await route.request('/api/commitments');
    const body=await response.json() as any;
    expect(body.commitments[0].agreement).toMatchObject({kind:"rendezvous",gameplay_certified:false});
    expect(body.commitments[0].agreement.outcome_scope).toContain("delivery and payment require separate receipts");
    expect(body.commitments[1].agreement).toBeNull();expect(body.commitments[2].agreement).toBeNull();
    expect(body.commitments[3].agreement).toBeNull();expect(body.commitments[4].agreement).toBeNull();
    for(const field of ["craft_operation_id","demand_id","spawn_id","123.456","proposal_json"])
      expect(JSON.stringify(body)).not.toContain(field);
  });

  test("serves a data-free static shell", async () => {
    const response = await createInspectorRoute(() => fakeDb() as never).request("/");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Soul Inspector");
  });

  test("returns bounded public fields and strips unsafe detail", async () => {
    const queries: unknown[][] = [];
    const fixtureDb = fakeDb();
    const db = { execute: async (...args: unknown[]) => {
      queries.push(args);
      return fixtureDb.execute();
    } };
    const response = await createInspectorRoute(() => db as never).request("/api/snapshot?hours=24&limit=50");
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    expect(body.counts["conversation.soul_reply"]).toBe(3);
    expect(body.population).toEqual({
      total_souls: 1000, online_bodies: 80,
      tiers: { simulated: 900, embodied: 20, hot: 80 },
      profiles: { player_like: 700, mixed: 220, character_rp: 80 },
    });
    expect(body.souls[0].persona).toEqual({ temperament: "cautious" });
    expect(body.souls[0].program.pb_strategies).toEqual({ enable: ["quest"], disable: ["pvp"] });
    expect(body.souls[0].player_profile).toMatchObject({ mode: "player_like", fictional_region: "US Midwest", rp_intensity: 10 });
    expect(body.souls[0].population).toEqual({ tier: "hot", reason: "near_human", priority: 800 });
    expect(body.events[0].detail).toEqual({ model: "test", reader_count: 8, actor_count: 4, moved: true });
    expect(body.model_usage).toEqual({
      input_tokens: 1200, output_tokens: 300, estimated_cost_usd: 0.0006, estimate_only: true,
    });
    expect(JSON.stringify(body)).not.toContain("player_guid");
    expect(JSON.stringify(body)).not.toContain("Bearer secret");
    expect(JSON.stringify(body)).not.toContain("generation_seed");
    expect(queries.every(([sql]) => !String(sql).includes("INTERVAL ?"))).toBeTrue();
    expect([...queries.slice(0, 1), ...queries.slice(2, 5), queries[6]!].every(([sql]) => String(sql).includes("TIMESTAMPADD(HOUR, ?, NOW())"))).toBeTrue();
    expect(String(queries[3]?.[0])).toContain("LIMIT 50");
    expect(queries[3]?.[1]).toEqual([-24]);
  });

  test("rejects unbounded query windows", async () => {
    const response = await createInspectorRoute(() => fakeDb() as never).request("/api/snapshot?hours=999&limit=5000");
    expect(response.status).toBe(400);
  });

  test("records only an allowlisted operator-attested scenario", async () => {
    const queries: unknown[][] = [];
    const db = { execute: async (...args: unknown[]) => { queries.push(args); return [[], []]; } };
    const route = createInspectorRoute(() => db as never);
    const accepted = await route.request("/api/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "opposite_personas", status: "passed", evidence_note: "client capture 12" }),
    });
    expect(accepted.status).toBe(200);
    expect(queries).toHaveLength(1);
    const rejected = await route.request("/api/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ scenario: "made_up", status: "passed", evidence_note: "trust me" }),
    });
    expect(rejected.status).toBe(400);
  });
});
