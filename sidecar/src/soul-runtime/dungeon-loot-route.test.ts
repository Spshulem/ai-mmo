import "../test-env.ts";
import {expect,test} from "bun:test";
import {Hono} from "hono";
import {createSidecarAuthMiddleware} from "../security.ts";
import {createContinuousLifeRoute} from "./continuous-life-route.ts";
test("native loot consent routes require auth, both rollout gates and fixed hybrid cohort; callers cannot assert authority",async()=>{
  const keys=["AI_MMO_SOUL_DUNGEON_ENABLED","AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED","SOUL_JEV_MODE","SOUL_JEV_COHORT"];
  const old=keys.map(k=>process.env[k]);let calls=0;
  const app=new Hono();app.use("*",createSidecarAuthMiddleware("synthetic-loot-test-token"));
  app.route("/soul/life",createContinuousLifeRoute(()=>{calls++;throw new Error("disabled loot must not reach DB");}));
  const own={boot_id:crypto.randomUUID(),lease_id:crypto.randomUUID(),soul_id:1,wire:"loot1"};
  const native={boot_id:own.boot_id,lease_id:own.lease_id,character_guid:101,wire:own.wire};
  const claim={boot_id:own.boot_id,soul_id:1,fresh_event_id:crypto.randomUUID()};
  const post=(name:string,body:unknown,auth=true)=>app.request(`/soul/life/dungeon-loot/${name}`,{method:"POST",
    headers:{"Content-Type":"application/json",...(auth?{Authorization:"Bearer synthetic-loot-test-token"}:{})},body:JSON.stringify(body)});
  try{
    for(const config of [
      {dungeon:"0",motor:"1",mode:"hybrid",n:100},{dungeon:"1",motor:"0",mode:"hybrid",n:100},
      {dungeon:"1",motor:"1",mode:"shadow",n:100},{dungeon:"1",motor:"1",mode:"hybrid",n:99},
    ]){
      process.env.AI_MMO_SOUL_DUNGEON_ENABLED=config.dungeon;process.env.AI_MMO_SOUL_DUNGEON_MOTOR_ENABLED=config.motor;
      process.env.SOUL_JEV_MODE=config.mode;process.env.SOUL_JEV_COHORT=Array.from({length:config.n},(_,i)=>i+1).join(",");
      expect((await post("consume",own,false)).status).toBe(401);
      expect((await post("native-current",native,false)).status).toBe(401);
      expect((await post("consume",own)).status).toBe(404);
      expect((await post("claim",claim,false)).status).toBe(401);
      expect((await post("dispatch",{...claim,lease_id:own.lease_id},false)).status).toBe(401);
      expect((await post("claim",claim)).status).toBe(404);
      expect((await post("dispatch",{...claim,lease_id:own.lease_id})).status).toBe(404);
      const candidates=()=>app.request(`/soul/life/dungeon-loot/candidates?boot_id=${own.boot_id}`,
        {headers:{Authorization:"Bearer synthetic-loot-test-token"}});
      expect(await (await candidates()).json()).toEqual({boot_id:own.boot_id,candidates:[]});
      expect(await (await post("native-current",native)).text()).toBe('{"current":false,"native_execution_observed":false}');
      for(const patch of [{current:true},{consent:true},{native_execution_observed:true}]){
        expect((await post("consume",{...own,...patch})).status).toBe(400);
        expect((await post("native-current",{...native,...patch})).status).toBe(400);
        expect((await post("claim",{...claim,...patch})).status).toBe(400);
        expect((await post("dispatch",{...claim,lease_id:own.lease_id,...patch})).status).toBe(400);
      }
      expect((await post("native-current",{...native,soul_id:1})).status).toBe(400);
    }
    expect(calls).toBe(0);
  }finally{keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];});}
});
