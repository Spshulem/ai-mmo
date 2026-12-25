import "../test-env.ts";
import { expect,test } from "bun:test";
import { Hono } from "hono";
import { createSidecarAuthMiddleware } from "../security.ts";
import { createContinuousLifeRoute } from "./continuous-life-route.ts";

test("encounter transport requires internal auth, default-off hybrid fixed cohort and strict server authority",async()=>{
  const keys=["AI_MMO_SOUL_DUNGEON_ENABLED","SOUL_JEV_MODE","SOUL_JEV_COHORT"],old=keys.map(k=>process.env[k]);
  let calls=0;
  const app=new Hono();app.use("*",createSidecarAuthMiddleware("synthetic-encounter-test-token"));
  app.route("/soul/life",createContinuousLifeRoute(()=>{calls++;throw new Error("DB must not be reached");}));
  const claim={boot_id:crypto.randomUUID(),fresh_event_ids:Array.from({length:5},()=>crypto.randomUUID())};
  const current={boot_id:claim.boot_id,encounter_id:crypto.randomUUID(),dispatch_id:crypto.randomUUID(),lease_ids:claim.fresh_event_ids};
  const bodies={claim,dispatch:{...claim,encounter_id:current.encounter_id},
    consume:{...current,owner_soul_id:1,owner_lease_id:current.lease_ids[0],wire:"enc1"},current,
    "native-dispatch":{boot_id:claim.boot_id,encounter_id:current.encounter_id,events:claim.fresh_event_ids.map((event_id,i)=>({
      event_id,soul_id:i+1,source:{kind:"native",identity:"worldserver.quest",boot_id:claim.boot_id},dedupe_key:`encounter-readiness:${event_id}`,
      kind:"quest.snapshot",actor_soul_id:i+1,actor_generation:0,occurred_at_ms:1,observed_at_ms:1,audience:"self",authority:"observed",
      payload_version:1,payload:{dungeon_encounter_observation:{}}}))}};
  const post=(name:string,body:unknown,auth=true)=>app.request(`/soul/life/dungeon-encounters/${name}`,{
    method:"POST",headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer synthetic-encounter-test-token"}:{})},body:JSON.stringify(body)});
  try{
    process.env.SOUL_JEV_MODE="hybrid";process.env.SOUL_JEV_COHORT=Array.from({length:100},(_,i)=>i+1).join(",");
    delete process.env.AI_MMO_SOUL_DUNGEON_ENABLED;
    const pickup=()=>app.request(`/soul/life/dungeon-encounters/dispatches?boot_id=${claim.boot_id}`,
      {headers:{Authorization:"Bearer synthetic-encounter-test-token"}});
    const candidates=()=>app.request(`/soul/life/dungeon-encounters/candidates?boot_id=${claim.boot_id}`,
      {headers:{Authorization:"Bearer synthetic-encounter-test-token"}});
    expect((await app.request(`/soul/life/dungeon-encounters/dispatches?boot_id=${claim.boot_id}`)).status).toBe(401);
    expect(await (await pickup()).json()).toEqual({boot_id:claim.boot_id,dispatches:[]});
    expect((await app.request(`/soul/life/dungeon-encounters/candidates?boot_id=${claim.boot_id}`)).status).toBe(401);
    expect(await (await candidates()).json()).toEqual({boot_id:claim.boot_id,candidates:[]});
    for(const [name,body] of Object.entries(bodies)){
      expect((await post(name,body,false)).status).toBe(401);
      const r=await post(name,body);
      if(name==="current")expect(await r.json()).toMatchObject({current:false,native_execution_observed:false});
      else expect(r.status).toBe(404);
    }
    process.env.AI_MMO_SOUL_DUNGEON_ENABLED="1";
    for(const [name,body] of Object.entries(bodies)){
      expect((await post(name,{...body,consent:true})).status).toBe(400);
      expect((await post(name,{...body,bindings:[]})).status).toBe(400);
    }
    expect((await post("claim",{...claim,fresh_event_ids:Array(5).fill(claim.fresh_event_ids[0])})).status).toBe(400);
    expect((await post("current",{...current,lease_ids:Array(5).fill(current.lease_ids[0])})).status).toBe(400);
    for(const config of [{mode:"shadow",ids:Array.from({length:100},(_,i)=>i+1)},
      {mode:"hybrid",ids:Array.from({length:99},(_,i)=>i+1)},{mode:"hybrid",ids:Array(100).fill(1)}]){
      process.env.SOUL_JEV_MODE=config.mode;process.env.SOUL_JEV_COHORT=config.ids.join(",");
      expect(await (await pickup()).json()).toEqual({boot_id:claim.boot_id,dispatches:[]});
      expect(await (await candidates()).json()).toEqual({boot_id:claim.boot_id,candidates:[]});
      for(const [name,body] of Object.entries(bodies)){
        const r=await post(name,body);
        if(name==="current")expect(await r.json()).toMatchObject({current:false});else expect(r.status).toBe(404);
      }
    }
    expect(calls).toBe(0);
  }finally{keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});}
});
