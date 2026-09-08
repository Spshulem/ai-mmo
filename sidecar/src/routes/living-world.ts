import { Hono } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { livingWorldConfig } from "../living-world/config.ts";
import { normalizePolicy } from "../living-world/policy.ts";
import { activePlayWindow } from "../living-world/sessions.ts";
import { readPlayerProfile } from "../living-world/profiles.ts";
import {bodyLimit} from "hono/body-limit";
import {NativeSessionStore} from "../living-world/native-sessions.ts";
import {CommitmentStore} from "../living-world/commitments.ts";
import {nativeQuestAuthority,recordQuestEvidence} from "../living-world/quest-evidence.ts";
import {WorkConflict} from "../living-world/actions.ts";
import {recordQuestOpportunity} from "../living-world/quest-opportunities.ts";
import {readQuestRecovery} from "../living-world/quest-recovery.ts";
import {QuestCancellationStore} from "../living-world/quest-cancellation-store.ts";

export function createLivingWorldRoute(getDb = pool, config = livingWorldConfig(), clock = () => new Date()) {
  const app = new Hono();
  app.use("/native/*",bodyLimit({maxSize:16384,onError:c=>c.json({error:"payload_too_large"},413)}));
  app.use("/commitments/*",bodyLimit({maxSize:16384,onError:c=>c.json({error:"payload_too_large"},413)}));
  // Observation and intent storage only: no action leasing/execution routes.
  app.get("/status", c => c.json({ enabled: config.enabled, execution_enabled: false,
    native_evidence_enabled:config.nativeEvidence===true,
    cohort_size: config.cohort.length, certified_capabilities: [], implementation_stage: "foundation_preview" }));
  app.get("/souls/:id/preview", async c => {
    if (!config.enabled) return c.json({ error: "living_world_disabled" }, 404);
    const id = z.coerce.number().int().positive().safe().safeParse(c.req.param("id"));
    if (!id.success || !config.cohort.includes(id.data)) return c.json({ error: "soul_not_enrolled" }, 404);
    const profile = await readPlayerProfile(getDb(), id.data);
    return c.json({ soul_id: id.data, policy: normalizePolicy(profile), active_window: activePlayWindow(profile, clock()),
      execution_enabled: false, note: "Schedule intent only; no login or progress is implied." });
  });
  const native=()=>new NativeSessionStore(getDb(),new Set(config.cohort),()=>clock().getTime());
  app.get("/native/quest-recovery",async c=>{
    c.header("Cache-Control","no-store");
    if(!config.enabled||!config.nativeEvidence)return c.json({error:"native_evidence_disabled"},404);
    try{return c.json(await readQuestRecovery(getDb(),new Set(config.cohort),c.req.query(),()=>clock().getTime(),config.abandonmentTrialId,config.cancellationTrialId??config.abandonmentTrialId??config.resumptionTrialId));}
    catch(error){
      if(error instanceof z.ZodError)return c.json({error:"invalid_native_contract"},400);
      if(error instanceof WorkConflict)return c.json({error:"native_recovery_not_ready"},409);
      return c.json({error:"native_recovery_unavailable"},503);
    }
  });
  const commitments=()=>{
    const registry=native();
    return new CommitmentStore(getDb(),nativeQuestAuthority({cohort:new Set(config.cohort),clock:()=>clock().getTime(),
      abandonmentTrialId:config.abandonmentTrialId,
      cancellationTrialId:config.cancellationRelease?config.cancellationTrialId:undefined,
      resumptionTrialId:config.resumptionTrialId,
      allowRendezvous:config.questRendezvous,
      bootId:c=>registry.currentBoot(c),currentActor:(c,id)=>registry.currentActor(c,id)}),()=>clock().getTime());
  };
  const handlers:Record<string,(body:unknown)=>Promise<unknown>>={
    "/native/quest-cancellation-intent":body=>{
      if(!config.cancellationTrialId)throw new WorkConflict("cancellation trial disabled");
      return new QuestCancellationStore(getDb(),new Set(config.cohort),config.cancellationTrialId,()=>clock().getTime()).issue(body);
    },
    "/native/quest-cancellation-ack":body=>{
      if(!config.cancellationTrialId)throw new WorkConflict("cancellation trial disabled");
      return new QuestCancellationStore(getDb(),new Set(config.cohort),config.cancellationTrialId,()=>clock().getTime()).acknowledge(body);
    },
    "/native/boot":body=>native().boot(body),
    "/native/session":body=>native().observe(body),
    "/native/quest-opportunity":body=>recordQuestOpportunity(getDb(),new Set(config.cohort),body,()=>clock().getTime(),config.questRendezvous),
    "/native/quest-evidence":async body=>{
      const conn=await getDb().getConnection();
      try{await conn.beginTransaction();const boot=await native().currentBoot(conn);
        const event_id=await recordQuestEvidence(conn,body,boot,new Set(config.cohort),clock().getTime());
        await conn.commit();return {event_id};
      }catch(error){await conn.rollback();throw error;}finally{conn.release();}
    },
    "/commitments/propose":body=>commitments().propose(body),
    "/commitments/transition":body=>commitments().transition(body),
  };
  for(const [path,handler] of Object.entries(handlers))app.post(path,async c=>{
    if(!config.enabled||!config.nativeEvidence)return c.json({error:"native_evidence_disabled"},404);
    let body:unknown;try{body=await c.req.json();}catch{return c.json({error:"invalid_json"},400);}
    try{return c.json(await handler(body));}catch(error){
      if(error instanceof z.ZodError)return c.json({error:"invalid_native_contract"},400);
      if(error instanceof WorkConflict)return c.json({error:"native_evidence_conflict"},409);
      // No DB errors, participant data, or operational configuration in responses.
      return c.json({error:"native_evidence_unavailable"},503);
    }
  });
  return app;
}
