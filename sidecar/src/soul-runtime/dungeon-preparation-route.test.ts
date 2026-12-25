import "../test-env.ts";
import { expect, test } from "bun:test";
import { createContinuousLifeRoute } from "./continuous-life-route.ts";

test("preparation endpoints stay default-off/cohort-only and reject caller-authored authority", async () => {
  const keys=["AI_MMO_SOUL_DUNGEON_ENABLED","SOUL_JEV_MODE","SOUL_JEV_COHORT"];
  const old=keys.map(key=>process.env[key]);let calls=0;
  const app=createContinuousLifeRoute(()=>{calls++;throw new Error("DB must not be reached");});
  const body={boot_id:crypto.randomUUID(),fresh_event_ids:Array.from({length:5},()=>crypto.randomUUID())};
  const post=(path:string,input:unknown)=>app.request(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(input)});
  try {
    process.env.SOUL_JEV_MODE="hybrid";process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(",");
    delete process.env.AI_MMO_SOUL_DUNGEON_ENABLED;
    const empty=await app.request(`/dungeon-preparations/candidates?boot_id=${body.boot_id}`);
    expect((await empty.json() as any).candidates).toEqual([]);
    const native={boot_id:body.boot_id,run_constraint:`dungeon_run:${crypto.randomUUID()}`,
      events:Array.from({length:5},(_,i)=>({event_id:crypto.randomUUID(),soul_id:i+1,source:{kind:"native",identity:"worldserver.quest",boot_id:body.boot_id},
        dedupe_key:crypto.randomUUID(),kind:"dungeon.preparation.snapshot",actor_soul_id:i+1,actor_generation:7,
        occurred_at_ms:Date.now(),observed_at_ms:Date.now(),audience:"self",authority:"observed",payload_version:1,payload:{}}))};
    expect((await post("/dungeon-preparations/native-claim",native)).status).toBe(404);
    expect((await post("/dungeon-preparations/claim",body)).status).toBe(404);
    expect((await post("/dungeon-preparations/dispatch",{...body,run_constraint:`dungeon_run:${crypto.randomUUID()}`})).status).toBe(404);
    const disabled=await post("/dungeon-preparations/current",{boot_id:body.boot_id,run_id:crypto.randomUUID(),
      dispatch_id:crypto.randomUUID(),lease_ids:body.fresh_event_ids});
    expect((await disabled.json() as any).current).toBe(false);
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED="1";
    for(const extra of [{team_id:0},{bindings:[]},{native_generation:1},{consent:true},{observed_at_ms:Date.now()}])
      expect((await post("/dungeon-preparations/claim",{...body,...extra})).status).toBe(400);
    expect((await post("/dungeon-preparations/claim",{...body,fresh_event_ids:Array(5).fill(body.fresh_event_ids[0])})).status).toBe(400);
    expect((await post("/dungeon-preparations/dispatch",{...body,run_constraint:`dungeon_run:${crypto.randomUUID()}`,role_mask:2})).status).toBe(400);
    process.env.SOUL_JEV_MODE="shadow";
    expect((await (await app.request(`/dungeon-preparations/candidates?boot_id=${body.boot_id}`)).json() as any).candidates).toEqual([]);
    expect((await post("/dungeon-preparations/native-claim",native)).status).toBe(404);
    expect((await post("/dungeon-preparations/claim",body)).status).toBe(404);
    process.env.SOUL_JEV_MODE="hybrid";process.env.SOUL_JEV_COHORT=Array.from({length:99},(_,i)=>i+1).join(",");
    expect((await post("/dungeon-preparations/claim",body)).status).toBe(404);
    process.env.SOUL_JEV_COHORT=Array(100).fill(1).join(",");
    expect((await post("/dungeon-preparations/claim",body)).status).toBe(404);
    expect(calls).toBe(0);
  } finally {keys.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i];});}
});
