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
import {ProfessionPreferenceStore} from "../living-world/profession-preferences.ts";
import {ItemDemandStore} from "../living-world/item-demand.ts";
import {trainingPaths,trainingRequest} from "../living-world/training-transport.ts";
import {purchasePaths,purchaseRequest} from "../living-world/purchase-transport.ts";
import {productionPaths,productionRequest,productionRejectionDetail} from "../living-world/production-transport.ts";
import {dynamicMaterialTradeRequest,materialTradePaths,materialTradeRequest} from "../living-world/material-trade-transport.ts";
import {rendezvousPaths,rendezvousRequest} from '../living-world/rendezvous-transport.ts';
import {RendezvousHandoff,handoffDynamicRendezvous,handoffRendezvous} from '../living-world/rendezvous-handoff.ts';
import {readNativeObjective} from "../native-objective-reader.ts";
import {consumeMeetingChoices} from '../living-world/meeting-choice-consumption.ts';
import {discoverDeliveryOpportunities} from '../living-world/delivery-opportunities.ts';
import {MeetingSiteObservation,MeetingSiteStore} from '../living-world/meeting-site-evidence.ts';
import {MeetingPlanRequest,MeetingPlanStore} from '../living-world/meeting-plan.ts';
import {readMeetingPlanIntent} from '../living-world/meeting-plan-intent.ts';
import {meetingRendezvousRequest} from '../living-world/meeting-rendezvous-transport.ts';
import {listReadyMeetingPlans} from '../living-world/ready-meeting-plans.ts';
import {prepareDynamicDelivery} from '../living-world/dynamic-delivery-plan.ts';

type TravelAdmissionSnapshot={available:boolean;age_ms?:number;reagent_runtime?:{world_tick_max_ms?:number}|null};

export function createLivingWorldRoute(getDb = pool, config = livingWorldConfig(), clock = () => new Date(),
  readObjective:(guid:number)=>Promise<TravelAdmissionSnapshot>=readNativeObjective) {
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
  app.get('/native/delivery-opportunities',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence)return c.json({error:'native_evidence_disabled'},404);
    const boot=z.string().uuid().safeParse(c.req.query('boot_id'));
    if(!boot.success)return c.json({error:'invalid_native_contract'},400);
    try{return c.json(await discoverDeliveryOpportunities(getDb(),config.cohort,boot.data,()=>clock().getTime()));}
    catch{return c.json({error:'delivery_opportunities_unavailable'},503);}
  });
  app.get('/native/owed-demand-hints',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence)return c.json({error:'native_evidence_disabled'},404);
    const boot=z.string().uuid().safeParse(c.req.query('boot_id'));
    if(!boot.success)return c.json({error:'invalid_native_contract'},400);
    let conn:import('mysql2/promise').PoolConnection|undefined;
    try{
      conn=await getDb().getConnection();await conn.beginTransaction();
      if(await native().currentBoot(conn)!==boot.data)throw new WorkConflict('retired runtime');
      const hints=await new ItemDemandStore(getDb(),new Set(config.cohort)).owedRefreshHints(conn);
      if(hints.length>50||hints.some(h=>!config.cohort.includes(h.soul_id)))throw new WorkConflict('hint outside cohort');
      await conn.commit();return c.json({boot_id:boot.data,hints,observation_only:true,command_authorized:false});
    }catch{if(conn)await conn.rollback();return c.json({error:'demand_hints_unavailable'},409);}
    finally{conn?.release();}
  });
  app.get('/native/meeting-plans/ready',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence||!config.meetingRendezvous)return c.json({error:'meeting_rendezvous_disabled'},404);
    const boot=z.string().uuid().safeParse(c.req.query('boot_id'));
    if(!boot.success)return c.json({error:'invalid_native_contract'},400);
    try{return c.json(await listReadyMeetingPlans(getDb,new Set(config.cohort),boot.data,()=>clock().getTime()));}
    catch{return c.json({error:'meeting_plans_unavailable'},503);}
  });
  app.get('/native/purchase-demand',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence||!config.purchaseTrialId)return c.json({error:'purchase_trial_disabled'},404);
    const query=z.object({boot_id:z.string().uuid(),item_id:z.coerce.number().int().positive().max(0xffffffff),
      buyer_soul_id:z.coerce.number().int().positive().safe().optional(),
      character_guid:z.coerce.number().int().positive().safe().optional(),
      generation:z.coerce.number().int().nonnegative().safe().optional(),
      output_count:z.coerce.number().int().positive().max(100000).default(1),
    }).strict().refine(q=>[q.buyer_soul_id,q.character_guid,q.generation].filter(v=>v!==undefined).length%3===0).safeParse(c.req.query());
    if(!query.success)return c.json({error:'invalid_native_contract'},400);
    let conn:import('mysql2/promise').PoolConnection|undefined;
    try{
      conn=await getDb().getConnection();await conn.beginTransaction();
      if(await native().currentBoot(conn)!==query.data.boot_id)throw new WorkConflict('retired runtime');
      const rows=await new ItemDemandStore(getDb(),new Set(config.cohort),()=>clock().getTime()).current(conn,query.data.boot_id);
      const demand=rows.find(d=>d.item_id===query.data.item_id&&d.remaining>=query.data.output_count);
      // Availability hint, not a reservation or command lease. Native activity is
      // checked again by the explicitly configured one-trip trial before movement.
      let buyer_available=false;
      if(query.data.buyer_soul_id!==undefined){
        const actor=await native().currentActor(conn,query.data.buyer_soul_id);
        if(actor?.boot_id===query.data.boot_id&&actor.character_guid===query.data.character_guid&&actor.generation===query.data.generation){
          const [mapping]=await conn.execute<import('mysql2/promise').RowDataPacket[]>(
            'SELECT character_guid FROM soul_playerbot WHERE soul_id=?',[query.data.buyer_soul_id]);
          const [reserved]=await conn.execute<import('mysql2/promise').RowDataPacket[]>(
            'SELECT commitment_id FROM soul_commitment_participant WHERE reserved_soul_id=? LIMIT 1',[query.data.buyer_soul_id]);
          buyer_available=mapping.length===1&&Number(mapping[0]!.character_guid)===actor.character_guid&&reserved.length===0;
        }
      }
      await conn.commit();conn.release();conn=undefined;
      // Do not spend a short one-trip allowance on startup overload. This is
      // fresh read-only headroom, not a reservation or permission to act.
      const sample=buyer_available&&demand?await readObjective(query.data.character_guid!):undefined;
      const tick=sample?.reagent_runtime?.world_tick_max_ms;
      const travel_headroom_available=sample?.available===true&&sample.age_ms!==undefined&&
        sample.age_ms>=0&&sample.age_ms<=5000&&tick!==undefined&&Number.isInteger(tick)&&tick>=0&&tick<=200;
      return c.json({demand:demand??null,buyer_available,travel_headroom_available,command_authorized:false});
    }catch(error){
      if(conn)await conn.rollback();
      return c.json({error:error instanceof WorkConflict?'native_evidence_conflict':'native_evidence_unavailable'},error instanceof WorkConflict?409:503);
    }finally{conn?.release();}
  });
  app.get('/souls/:id/item-demand/:item',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence)return c.json({error:'native_evidence_disabled'},404);
    const id=z.coerce.number().int().positive().safe().safeParse(c.req.param('id'));
    const item=z.coerce.number().int().positive().max(0xffffffff).safeParse(c.req.param('item'));
    if(!id.success||!config.cohort.includes(id.data))return c.json({error:'soul_not_enrolled'},404);
    if(!item.success)return c.json({error:'invalid_native_contract'},400);
    try{return c.json(await new ItemDemandStore(getDb(),new Set(config.cohort)).revision(id.data,item.data));}
    catch{return c.json({error:'native_evidence_unavailable'},503);}
  });
  app.get('/souls/:id/profession-preferences',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence)return c.json({error:'native_evidence_disabled'},404);
    const id=z.coerce.number().int().positive().safe().safeParse(c.req.param('id'));
    if(!id.success||!config.cohort.includes(id.data))return c.json({error:'soul_not_enrolled'},404);
    try{return c.json(await new ProfessionPreferenceStore(getDb(),new Set(config.cohort)).read(id.data));}
    catch{return c.json({error:'profession_preferences_unavailable'},503);}
  });
  // Lookup hints only. The native reporter must still observe a live bot body
  // and resolve its mapping before recording a session or granting authority.
  app.get('/native/cohort',async c=>{
    c.header('Cache-Control','no-store');
    if(!config.enabled||!config.nativeEvidence)return c.json({error:'native_evidence_disabled'},404);
    const boot=z.string().uuid().safeParse(c.req.query('boot_id'));
    if(!boot.success)return c.json({error:'invalid_native_contract'},400);
    const conn=await getDb().getConnection();
    try{
      await conn.beginTransaction();
      if(await native().currentBoot(conn)!==boot.data)throw new WorkConflict('retired runtime');
      const [rows]=await conn.execute<import('mysql2/promise').RowDataPacket[]>(
        `SELECT soul_id,character_guid FROM soul_playerbot WHERE soul_id IN (${config.cohort.map(()=>'?').join(',')}) ORDER BY soul_id LIMIT 50`,config.cohort);
      const members=z.array(z.object({soul_id:z.coerce.number().int().positive().safe(),character_guid:z.coerce.number().int().positive().safe()})).max(50).parse(rows);
      if(members.some(m=>!config.cohort.includes(m.soul_id))||new Set(members.map(m=>m.character_guid)).size!==members.length)throw new WorkConflict('mapping changed');
      await conn.commit();return c.json({boot_id:boot.data,members,observation_only:true,command_authorized:false});
    }catch{await conn.rollback();return c.json({error:'native_cohort_unavailable'},409);}finally{conn.release();}
  });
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
    "/native/item-demand":body=>new ItemDemandStore(getDb(),new Set(config.cohort),()=>clock().getTime()).observe(body),
    "/native/profession-plan-current":body=>new ProfessionPreferenceStore(getDb(),new Set(config.cohort),()=>clock().getTime()).planNative(body,true),
    "/native/profession-preference":body=>new ProfessionPreferenceStore(getDb(),new Set(config.cohort),()=>clock().getTime()).update(body),
    "/native/profession-plan":body=>new ProfessionPreferenceStore(getDb(),new Set(config.cohort),()=>clock().getTime()).planNative(body),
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
  for(const path of trainingPaths)handlers[`/native/training/${path}`]=body=>
    trainingRequest(path,body,getDb,new Set(config.cohort),config.trainingTrialId!,()=>clock().getTime());
  for(const path of purchasePaths)handlers[`/native/purchase/${path}`]=body=>
    purchaseRequest(path,body,getDb,new Set(config.cohort),config.purchaseTrialId!,()=>clock().getTime());
  for(const path of productionPaths)handlers[`/native/production/${path}`]=body=>
    productionRequest(path,body,getDb,new Set(config.cohort),config.productionTrialId!,()=>clock().getTime());
  for(const path of materialTradePaths)handlers[`/native/material-trade/${path}`]=body=>
    materialTradeRequest(path,body,getDb,new Set(config.cohort),config.materialTradeTrialId!,config.materialTradeCharactersSchema!,()=>clock().getTime());
  for(const path of materialTradePaths)handlers[`/native/meeting-delivery/${path}`]=body=>
    dynamicMaterialTradeRequest(path,body,getDb,new Set(config.cohort),config.materialTradeCharactersSchema!,()=>clock().getTime());
  for(const path of rendezvousPaths)handlers[`/native/rendezvous/${path}`]=body=>
    rendezvousRequest(path,body,getDb,new Set(config.cohort),config.rendezvousScope!,()=>clock().getTime());
  for(const path of rendezvousPaths)handlers[`/native/meeting-rendezvous/${path}`]=body=>
    meetingRendezvousRequest(path,body,getDb,new Set(config.cohort),()=>clock().getTime());
  handlers['/native/meeting-sites']=body=>{
    const q=MeetingSiteObservation.parse(body);
    return new MeetingSiteStore(getDb(),new Set(config.cohort),()=>clock().getTime()).record(q);
  };
  handlers['/native/meeting-plans']=body=>{
    const q=MeetingPlanRequest.parse(body);
    return new MeetingPlanStore(getDb(),new Set(config.cohort),()=>clock().getTime()).promote(q);
  };
  handlers['/native/meeting-plans/intent']=body=>readMeetingPlanIntent(getDb,new Set(config.cohort),body,()=>clock().getTime());
  handlers['/native/rendezvous/choices']=body=>consumeMeetingChoices(getDb,new Set(config.cohort),config.rendezvousScope!,body,()=>clock().getTime());
  handlers['/native/rendezvous/handoff']=body=>{
    const q=RendezvousHandoff.parse(body);
    if(q.trade_commitment_id!==config.materialTradeTrialId)throw new WorkConflict('rendezvous handoff outside trade trial');
    return handoffRendezvous(getDb(),new Set(config.cohort),config.rendezvousScope!,config.materialTradeTrialId!,q,()=>clock().getTime());
  };
  handlers['/native/meeting-delivery/prepare']=body=>
    prepareDynamicDelivery(getDb(),new Set(config.cohort),body,()=>clock().getTime(),config.materialTradePriceCopper??0);
  handlers['/native/meeting-delivery/handoff']=body=>
    handoffDynamicRendezvous(getDb(),new Set(config.cohort),RendezvousHandoff.parse(body),()=>clock().getTime());
  for(const [path,handler] of Object.entries(handlers))app.post(path,async c=>{
    if(!config.enabled||!config.nativeEvidence)return c.json({error:"native_evidence_disabled"},404);
    if(path.startsWith('/native/training/')&&!config.trainingTrialId)return c.json({error:'training_trial_disabled'},404);
    if(path.startsWith('/native/purchase/')&&!config.purchaseTrialId)return c.json({error:'purchase_trial_disabled'},404);
    if(path.startsWith('/native/production/')&&!config.productionTrialId)return c.json({error:'production_trial_disabled'},404);
    if(path.startsWith('/native/material-trade/')&&(!config.materialTradeTrialId||!config.materialTradeCharactersSchema))return c.json({error:'material_trade_trial_disabled'},404);
    if(path.startsWith('/native/meeting-delivery/')&&(!config.meetingRendezvous||!config.materialTradeCharactersSchema))return c.json({error:'meeting_delivery_disabled'},404);
    if(path.startsWith('/native/rendezvous/')&&!config.rendezvousScope)return c.json({error:'rendezvous_trial_disabled'},404);
    if(path.startsWith('/native/meeting-rendezvous/')&&!config.meetingRendezvous)return c.json({error:'meeting_rendezvous_disabled'},404);
    if(path==='/native/rendezvous/handoff'&&(!config.materialTradeTrialId||!config.materialTradeCharactersSchema))return c.json({error:'material_trade_trial_disabled'},404);
    let body:unknown;try{body=await c.req.json();}catch{return c.json({error:"invalid_json"},400);}
    try{return c.json(await handler(body));}catch(error){
      if(error instanceof z.ZodError)return c.json({error:"invalid_native_contract"},400);
      if(path.startsWith('/native/production/')){
        const stage=productionPaths.find(candidate=>path===`/native/production/${candidate}`);
        const detail=stage&&productionRejectionDetail(error,stage);
        if(detail)return c.json(detail,409);
      }
      if(error instanceof WorkConflict)return c.json({error:"native_evidence_conflict"},409);
      // No DB errors, participant data, or operational configuration in responses.
      return c.json({error:"native_evidence_unavailable"},503);
    }
  });
  return app;
}
