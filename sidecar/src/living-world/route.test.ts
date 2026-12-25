import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { Pool } from "mysql2/promise";
import { createLivingWorldRoute } from "../routes/living-world.ts";
import { createSidecarAuthMiddleware } from "../security.ts";
test("foundation routes stay authenticated, disabled by default, and non-executing", async () => {
  const app = new Hono();
  app.use("*", createSidecarAuthMiddleware("test-internal-token"));
  app.route("/living-world", createLivingWorldRoute(() => { throw new Error("no database access"); }, { enabled: false, execution: false, cohort: [] }));
  expect((await app.request("/living-world/status")).status).toBe(401);
  const headers = { authorization: "Bearer test-internal-token" };
  const status = await (await app.request("/living-world/status", { headers })).json() as { execution_enabled: boolean };
  expect(status.execution_enabled).toBe(false);
  expect((await app.request("/living-world/souls/7/preview", { headers })).status).toBe(404);
  expect((await app.request("/living-world/actions/lease", { method: "POST", headers })).status).toBe(404);
});
test("preview is cohort-bound and returns intent rather than claiming a logged-in body", async () => {
  const db = { execute: async () => [[], []] } as unknown as Pool;
  const route = createLivingWorldRoute(() => db, { enabled: true, execution: false, cohort: [7] }, () => new Date("2026-09-04T20:00:00Z"));
  expect((await route.request("/souls/8/preview")).status).toBe(404);
  const result = await (await route.request("/souls/7/preview")).json() as { soul_id: number; policy: { disclosure: string }; execution_enabled: boolean };
  expect(result.soul_id).toBe(7);
  expect(result.policy.disclosure).toBe("AI-controlled synthetic player");
  expect(result.execution_enabled).toBe(false);
});
test("native writers need authentication and independent opt-in",async()=>{
  for(const nativeEvidence of [false,true]){
    const app=new Hono();app.use("*",createSidecarAuthMiddleware("test-internal-token"));
    app.route("/living-world",createLivingWorldRoute(()=>{throw Error("database must not be reached");},{enabled:true,execution:false,cohort:[7],nativeEvidence}));
    expect((await app.request('/living-world/native/quest-recovery')).status).toBe(401);
    if(!nativeEvidence)expect((await app.request('/living-world/native/quest-recovery', {headers:{authorization:'Bearer test-internal-token'}})).status).toBe(404);
    for(const path of ["native/boot","native/session","native/profession-preference","native/quest-evidence","native/quest-opportunity","native/quest-cancellation-intent","native/quest-cancellation-ack","commitments/propose","commitments/transition"]){
      expect((await app.request(`/living-world/${path}`,{method:"POST",body:"{}"})).status).toBe(401);
      const response=await app.request(`/living-world/${path}`,{method:"POST",headers:{authorization:"Bearer test-internal-token","content-type":"application/json"},body:"not json"});
      expect(response.status).toBe(nativeEvidence?400:404);
    }
  }
});
test("native evidence alone does not enable cancellation issuance",async()=>{
  let reads=0;
  const route=createLivingWorldRoute(()=>{reads++;throw Error("no database access");},{enabled:true,execution:false,cohort:[7,8],nativeEvidence:true});
  for(const path of ["quest-cancellation-intent","quest-cancellation-ack"]){
    const response=await route.request(`/native/${path}`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    expect(response.status).toBe(409);expect(reads).toBe(0);
    expect(await response.json()).toEqual({error:"native_evidence_conflict"});
  }
});
