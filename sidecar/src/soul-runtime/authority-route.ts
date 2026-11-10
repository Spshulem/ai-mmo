import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { RowDataPacket, ResultSetHeader } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../db.ts';
import { completeStructured } from '../llm.ts';
import { env } from '../env.ts';
import { AuthorityRequestSchema, ChoiceSchema, AUTHORITY_PROMPT, digest, validateChoice, claimable, type Choice } from './authority.ts';
import { commitmentMemory } from '../living-world/commitment-memory.ts';
import {activityAdmission} from './activity-admission.ts';
import { authorityJudgment, judge, recordJudgment } from './judgment.ts';
import { jevConfig, fixedCohortSize } from '../jev.ts';
import { readDecisionProfile } from './decision-profile.ts';
import { readDecisionLifeContext } from './decision-life-context.ts';
import { PvpIdleSchema, reconcilePvpIdle, type PvpCompletionVerifier } from './pvp-reconciliation.ts';
import { ContinuousLifeStore } from './continuous-life-store.ts';
import { pvpLifeEvent } from './pvp-life.ts';
import { PvpNativeWitnessSchema, validatePvpNativeWitness } from './pvp-witness.ts';
import { AuctionJournalSchema, auctionJournalMatches, auctionOutcomeEvent, readAuctionSnapshot } from './auction-reconciliation.ts';
import { AuctionCollectionWitnessSchema, validateCollectionContext } from './auction-collection.ts';
import { AuctionListingWitnessSchema, listingMatchesOrigin, validateListingContext } from './auction-listing.ts';
import { collectionMatchesSale, collectionMatchesConsent } from './auction-collection-choice.ts';
import { AuctionPurchaseWitnessSchema,purchaseMatchesListing,purchaseMatchesConsent,
  purchaseListingCurrent,readPurchaseSnapshot,reconcilePurchase } from './auction-purchase.ts';
import { AuctionPickupWitnessSchema,pickupMatchesPurchase,pickupMatchesConsent,
  pickupMailCurrent,readPickupSnapshot,reconcilePickup,type AuctionPickupOffer } from './auction-pickup.ts';
import { SoulLifeEventSchema } from './continuous-life.ts';
import { readCurrentNativeBody } from './current-native-body.ts';
import {ChatDeliveryWitnessSchema,chatSnapshot,validateChatDelivery,chatDeliveryEvent} from './chat-delivery.ts';
import {CoordinationFollowWitnessSchema,validateCoordinationFollow,coordinationFollowEvent} from './coordination-follow.ts';
import {CoordinationAttackWitnessSchema,validateCoordinationAttack,coordinationAttackEvent} from './coordination-attack.ts';
import { EarnedAuctionIntent, NativeListingReceipt, reconcileOwnedAuction } from '../owned-auction-receipt.ts';
import { coreSchemas } from '../core-dialect.ts';

const claimSchema=z.object({decision_id:z.string().uuid(),character_guid:z.number().int().positive(),
  player_guid:z.number().int().positive(),snapshot:z.string().min(1).max(2000)}).strict();
const receiptSchema=z.object({decision_id:z.string().uuid(),character_guid:z.number().int().positive(),
  player_guid:z.number().int().positive(),outcome:z.enum(['issued','rejected','unknown'])}).strict();
const deliverySchema=receiptSchema.extend({outcome:z.enum(['native_accepted','unknown']),
  native_witness:ChatDeliveryWitnessSchema.optional()});
const pvpProgressSchema=claimSchema.extend({source:z.enum(['native_bg_snapshot','native_pvpstats']),
  phase:z.enum(['entered','completed']),instance_id:z.number().int().positive().max(0xffffffff),
  native_witness:PvpNativeWitnessSchema.optional()}).strict();
interface DecisionRow extends RowDataPacket {state:string;expired:number;snapshot_hash:string;character_guid:number;player_guid:number;result_json:unknown;request_hash:string}
function decode(v:unknown):any {return typeof v==='string'?JSON.parse(v):v;}
async function verifiedPickupPurchase(conn:PoolConnection,o:AuctionPickupOffer,soulId:number){
  const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
    UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision WHERE soul_id=? AND character_guid=?
    AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='buy_auction'
    AND JSON_EXTRACT(result_json,'$.purchase_mail_id')=? LIMIT 2`,[soulId,o.character_guid,o.mail_id]);
  const r=rows[0];
  return rows.length===1&&pickupMatchesPurchase(o,r)&&r.snapshot_hash===digest(decode(r.request_json).snapshot)?r:null;
}
const verifyPvpCompletion:PvpCompletionVerifier=async(db,_instanceId,characterGuid,enteredAt)=>{
  // pvpstats_battlegrounds.id is a statistics-row ID, not Battleground::GetInstanceID().
  // The authority row already binds the runtime instance at entry. While that
  // attempt remains unresolved the soul cannot queue again, so the same actor's
  // first durable WSG result after entry is the completion receipt for it.
  const [rows]=await db.execute(`SELECT 1 FROM ${coreSchemas().characters}.pvpstats_battlegrounds b
    JOIN ${coreSchemas().characters}.pvpstats_players p ON p.battleground_id=b.id
    WHERE b.type=2 AND p.character_guid=? AND b.date>=? AND b.date<=TIMESTAMPADD(HOUR,6,?)
    ORDER BY b.date LIMIT 1`,[characterGuid,enteredAt,enteredAt]);
  return Array.isArray(rows)&&rows.length===1;
};

export function createAuthorityRoute(getDb=pool, infer=completeStructured, completedPvp=verifyPvpCompletion,
  auctionSnapshot=readAuctionSnapshot,purchaseSnapshot=readPurchaseSnapshot,pickupSnapshot=readPickupSnapshot,
  currentBody=readCurrentNativeBody) {
  const app=new Hono();
  app.post('/decide',zValidator('json',AuthorityRequestSchema),async c=>{
    const q=c.req.valid('json'), db=getDb(), conn=await db.getConnection();
    let soul:RowDataPacket|undefined;
    try {
      await conn.beginTransaction();
      // Lock the durable body mapping, not a missing decision row. Every writer
      // serializes here, including requests from different humans/channels.
      const [mapping]=await conn.execute<RowDataPacket[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE',[q.character_guid]);
      if(!mapping[0]) {await conn.rollback();return c.json({error:'unmapped_soul'},404);}
      const [same]=await conn.execute<DecisionRow[]>('SELECT *,deadline<=NOW(3) expired FROM soul_authority_decision WHERE decision_id=?',[q.decision_id]);
      if(same[0]) {await conn.rollback();return c.json({error:same[0].request_hash===digest(q)?'decision_already_received':'decision_id_conflict'},409);}
      const [busy]=await conn.execute<RowDataPacket[]>("SELECT decision_id FROM soul_authority_decision WHERE soul_id=? AND state IN ('thinking','ready','claimed') AND deadline>NOW(3) LIMIT 1",[mapping[0].soul_id]);
      if(busy.length) {await conn.rollback();return c.json({error:'soul_decision_busy'},409);}
      if(q.chat_observation){
        const o=q.chat_observation,config=jevConfig(),actor=await currentBody(conn,Number(mapping[0].soul_id),q.character_guid);
        if(config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||
          new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(mapping[0].soul_id))||
          !actor||o.boot_id!==actor.boot_id||o.native_generation!==actor.native_generation||
          o.actor_generation!==actor.generation||o.snapshot!==chatSnapshot(o)||
          o.observed_at_ms<actor.started_ms||o.observed_at_ms>actor.now_ms||actor.now_ms-o.observed_at_ms>10000){
          await conn.rollback();return c.json({error:'chat_context_not_current'},409);
        }
      }
      if(q.pickup_observation){
        const o=q.pickup_observation,config=jevConfig();
        if(process.env.AI_MMO_SOUL_AUCTION_PICKUP_ENABLED!=='1'||config.mode!=='hybrid'||config.samplePercent!==0||
          config.cohort.length!==fixedCohortSize()||new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(mapping[0].soul_id))){
          await conn.rollback();return c.json({error:'pickup_disabled_or_outside_fixed_cohort'},409);
        }
        const actor=await currentBody(conn,Number(mapping[0].soul_id),q.character_guid);
        if(!actor||actor.boot_id!==o.boot_id||actor.native_generation!==o.native_generation||Number(actor.generation)!==o.actor_generation||Number(actor.online)!==1||
          Number(actor.observed_ms)>Number(actor.now_ms)||Number(actor.now_ms)-Number(actor.observed_ms)>120000||
          o.observed_at_ms>Number(actor.now_ms)||Number(actor.now_ms)-o.observed_at_ms>45000||
          !await verifiedPickupPurchase(conn,o,Number(mapping[0].soul_id))){
          await conn.rollback();return c.json({error:'pickup_opportunity_not_current'},409);
        }
        const [open]=await conn.execute<RowDataPacket[]>(`SELECT decision_id FROM soul_authority_decision
          WHERE soul_id=? AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='take_auction_item'
          AND JSON_EXTRACT(request_json,'$.pickup_observation.mail_id')=?
          AND (state='claimed' OR JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) IN ('issued','unknown')) LIMIT 1`,
          [mapping[0].soul_id,o.mail_id]);
        if(open.length){await conn.rollback();return c.json({error:'pickup_previous_attempt_consumed'},409);}
        if(!pickupMailCurrent(o,await pickupSnapshot(conn,o))){
          await conn.rollback();return c.json({error:'pickup_mail_not_current'},409);
        }
      }
      if(q.purchase_observation){
        const o=q.purchase_observation,config=jevConfig();
        if(process.env.AI_MMO_SOUL_AUCTION_PURCHASE_ENABLED!=='1'||config.mode!=='hybrid'||
          config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||new Set(config.cohort).size!==fixedCohortSize()||
          !config.cohort.includes(Number(mapping[0].soul_id))){
          await conn.rollback();return c.json({error:'purchase_disabled_or_outside_fixed_cohort'},409);
        }
        const [listings]=await conn.execute<RowDataPacket[]>('SELECT * FROM soul_authority_decision WHERE decision_id=?',[o.listing_decision_id]);
        const listing=listings[0];
        const actor=await currentBody(conn,Number(mapping[0].soul_id),q.character_guid);
        if(!listing||Number(listing.soul_id)===Number(mapping[0].soul_id)||
          !config.cohort.includes(Number(listing.soul_id))||!purchaseMatchesListing(o,listing)||
          !actor||actor.boot_id!==o.boot_id||actor.native_generation!==o.native_generation||Number(actor.generation)!==o.actor_generation||Number(actor.online)!==1||
          Number(actor.observed_ms)>Number(actor.now_ms)||Number(actor.now_ms)-Number(actor.observed_ms)>120000||
          o.observed_at_ms>Number(actor.now_ms)||Number(actor.now_ms)-o.observed_at_ms>45000){
          await conn.rollback();return c.json({error:'purchase_opportunity_not_current'},409);
        }
        const [open]=await conn.execute<RowDataPacket[]>(`SELECT decision_id FROM soul_authority_decision
          WHERE JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='buy_auction'
          AND JSON_EXTRACT(request_json,'$.purchase_observation.auction_id')=?
          AND (state='claimed' OR JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) IN ('issued','unknown')) LIMIT 1`,[o.auction_id]);
        if(open.length){await conn.rollback();return c.json({error:'purchase_previous_attempt_consumed'},409);}
        if(!purchaseListingCurrent(o,await purchaseSnapshot(conn,o))){
          await conn.rollback();return c.json({error:'purchase_listing_not_current'},409);
        }
      }
      if(q.collection_observation){
        const o=q.collection_observation,config=jevConfig();
        if(config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||
          new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(mapping[0].soul_id))){
          await conn.rollback();return c.json({error:'collection_outside_fixed_cohort'},409);
        }
        const [listings]=await conn.execute<RowDataPacket[]>('SELECT * FROM soul_authority_decision WHERE decision_id=?',
          [o.listing_decision_id]);
        const listing=listings[0];
        const actor=await currentBody(conn,Number(mapping[0].soul_id),q.character_guid);
        if(!listing||Number(listing.soul_id)!==Number(mapping[0].soul_id)||!collectionMatchesSale(o,listing)||
          !actor||actor.boot_id!==o.boot_id||actor.native_generation!==o.native_generation||Number(actor.generation)!==o.actor_generation||Number(actor.online)!==1||
          Number(actor.observed_ms)>Number(actor.now_ms)||Number(actor.now_ms)-Number(actor.observed_ms)>120000||
          o.observed_at_ms>Number(actor.now_ms)||Number(actor.now_ms)-o.observed_at_ms>45000){
          await conn.rollback();return c.json({error:'collection_opportunity_not_current'},409);
        }
        const [open]=await conn.execute<RowDataPacket[]>(`SELECT decision_id FROM soul_authority_decision
          WHERE soul_id=? AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='collect_auction'
          AND JSON_EXTRACT(request_json,'$.collection_observation.mail_id')=?
          AND (state='claimed' OR JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) IN ('issued','unknown'))
          LIMIT 1`,[mapping[0].soul_id,o.mail_id]);
        if(open.length){await conn.rollback();return c.json({error:'collection_previous_attempt_consumed'},409);}
      }
      if(q.options.some(o=>o.action==='queue_warsong')){
        // An expired/uncertain queue attempt cannot silently become another
        // ticket. Native completion or fresh native idle reconciliation is
        // required before a subsequent choice, including after restart.
        const [open]=await conn.execute<RowDataPacket[]>(`SELECT decision_id FROM soul_authority_decision
          WHERE soul_id=? AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='queue_warsong'
          AND (state='claimed' OR JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) IN ('issued','unknown'))
          AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_phase')),'') NOT IN ('completed','ended_unverified') LIMIT 1`,[mapping[0].soul_id]);
        if(open.length){await conn.rollback();return c.json({error:'pvp_previous_attempt_unresolved'},409);}
      }
      if(q.channel==='activity'){
        // Same per-soul lock as insertion: concurrent callers and process
        // restarts cannot bypass admission. Failures also back off. No extra
        // model call for a new UUID describing the same unchanged opportunity.
        const [recent]=await conn.execute<(RowDataPacket&{request_json:unknown;age_seconds:number})[]>(
          `SELECT request_json,TIMESTAMPDIFF(SECOND,created_at,NOW(3)) age_seconds
           FROM soul_authority_decision WHERE soul_id=? AND created_at>TIMESTAMPADD(SECOND,-900,NOW(3))
           AND JSON_UNQUOTE(JSON_EXTRACT(request_json,'$.channel'))='activity'
           ORDER BY created_at DESC LIMIT 20`,[mapping[0].soul_id]);
        const blocked=activityAdmission(q,recent);
        if(blocked){await conn.rollback();return c.json({error:blocked},409);}
      }
      const [souls]=await conn.execute<RowDataPacket[]>('SELECT id,name,persona_json FROM soul WHERE id=?',[mapping[0].soul_id]);
      soul=souls[0];
      if(!soul){await conn.rollback();return c.json({error:'missing_soul'},404);}
      await conn.execute("INSERT INTO soul_authority_decision(decision_id,soul_id,character_guid,player_guid,request_hash,snapshot_hash,request_json,state,deadline) VALUES(?,?,?,?,?,?,?,'thinking',TIMESTAMPADD(SECOND,45,NOW(3)))",
        [q.decision_id,soul.id,q.character_guid,q.player_guid,digest(q),digest(q.snapshot),JSON.stringify(q)]);
      await conn.commit();
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
    let candidate: ReturnType<typeof authorityJudgment>=null;
    let evaluated: Awaited<ReturnType<typeof judge<Choice>>>=null;
    try {
      // Private pair memory must not be injected into public decisions.
      const [memories]=q.channel==='whisper'?await db.execute<RowDataPacket[]>('SELECT speaker,content FROM memory WHERE soul_id=? AND player_guid=? ORDER BY ts DESC LIMIT 10',[soul!.id,q.player_guid]):[[]];
      const obligations=q.channel==='whisper'?await commitmentMemory(db,soul!.id,q.player_guid):'';
      const [goals]=await db.execute<RowDataPacket[]>('SELECT goal_text,goal_source FROM soul_goal WHERE soul_id=? LIMIT 1',[soul!.id]);
      const life=await readDecisionLifeContext(db,Number(soul!.id));
      const [pvpHistory]=q.options.some(o=>o.action==='queue_warsong')?await db.execute<RowDataPacket[]>(`SELECT
        JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.dispatch_outcome')) dispatch_outcome,
        JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_phase')) observed_phase,
        JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_end_reason')) end_reason
        FROM soul_authority_decision WHERE soul_id=? AND decision_id<>?
        AND JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.action'))='queue_warsong'
        AND (JSON_EXTRACT(result_json,'$.dispatch_outcome') IS NULL
          OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(result_json,'$.pvp_phase')),'')<>'ended_unverified'
          OR UNIX_TIMESTAMP(created_at)*1000>=COALESCE((SELECT started_ms FROM soul_native_runtime WHERE singleton=1),0))
        ORDER BY created_at DESC LIMIT 3`,[soul!.id,q.decision_id]):[[]];
      const state={persona:decode(soul!.persona_json),player_profile:await readDecisionProfile(db,Number(soul!.id)),
          recent_pvp_attempts:pvpHistory,
          goal:goals[0]??null,obligations,
          ...life,
          memories:[...memories].reverse(),message:q.message,channel:q.channel,snapshot:q.snapshot,context:q.context,
          economic_observation:q.economic_observation??null,collection_observation:q.collection_observation??null,
          purchase_observation:q.purchase_observation??null,pickup_observation:q.pickup_observation??null,options:q.options};
      candidate=q.options.some(o=>o.action==='queue_warsong')?null:authorityJudgment(q,Number(soul!.id),state);
      evaluated=candidate?await judge(candidate):null;
      const reasoningStart=performance.now();
      const output=evaluated?.value?{parsed:evaluated.value,tokensIn:evaluated.observation.tokens_in,tokensOut:evaluated.observation.tokens_out}
        :await infer({model:env.MODEL_CHATTER,system:AUTHORITY_PROMPT,user:JSON.stringify(state),
        schema:ChoiceSchema,schemaName:'soul_authority_choice',maxTokens:700,signal:AbortSignal.timeout(35000),
        budgetClass:q.channel==='activity'?'background':'interactive'});
      const reasoningLatency=evaluated?.value?0:Math.round(performance.now()-reasoningStart);
      const choice=validateChoice(output.parsed,q.options,q.channel==='activity');
      const [updated]=await db.execute<ResultSetHeader>("UPDATE soul_authority_decision SET result_json=?,state=?,deadline=TIMESTAMPADD(SECOND,15,NOW(3)) WHERE decision_id=? AND state='thinking' AND deadline>NOW(3)",
        [JSON.stringify({...choice,model:evaluated?.value?evaluated.observation.model:env.MODEL_CHATTER,tokens_in:output.tokensIn,tokens_out:output.tokensOut}),choice.action?'ready':'observed',q.decision_id]);
      if(candidate&&evaluated) await recordJudgment(db,candidate,evaluated.observation,choice,updated.affectedRows===1,reasoningLatency);
      if(updated.affectedRows!==1) return c.json({error:'decision_expired'},409);
      let claimExpiresAtMs:number|undefined;
      if(choice.action==='queue_warsong'){
        // Return the original persisted ready deadline. Native may wait for
        // identical-scope readiness, but cannot renew consent or retry a claim.
        const [ready]=await db.execute<RowDataPacket[]>(`SELECT UNIX_TIMESTAMP(deadline)*1000 expires_at_ms
          FROM soul_authority_decision WHERE decision_id=? AND state='ready' AND deadline>NOW(3)`,[q.decision_id]);
        claimExpiresAtMs=Number(ready[0]?.expires_at_ms);
        if(!Number.isSafeInteger(claimExpiresAtMs)||claimExpiresAtMs<=0)
          return c.json({error:'approval_not_current'},409);
      }
      return c.json({...choice,decision_id:q.decision_id,
        ...(claimExpiresAtMs===undefined?{}:{claim_expires_at_ms:claimExpiresAtMs})});
    }catch(e){
      if(candidate&&evaluated) await recordJudgment(db,candidate,evaluated.observation,null,false,0);
      await db.execute("UPDATE soul_authority_decision SET state='failed' WHERE decision_id=? AND state='thinking'",[q.decision_id]);
      throw e;
    }
  });
  app.post('/claim',zValidator('json',claimSchema),async c=>{
    const q=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.execute<DecisionRow[]>('SELECT *,deadline<=NOW(3) expired FROM soul_authority_decision WHERE decision_id=? FOR UPDATE',[q.decision_id]);
      const row=rows[0];
      if(!row||!claimable(row,q)){await conn.rollback();return c.json({error:'approval_not_current'},409);}
      const stored=decode(row.result_json);
      const choice=ChoiceSchema.parse({choice:stored.choice,action:stored.action,say:stored.say,reason:stored.reason});
      if(choice.choice!=='accept'||!choice.action){await conn.rollback();return c.json({error:'action_not_approved'},409);}
      await conn.execute("UPDATE soul_authority_decision SET state='claimed',deadline=TIMESTAMPADD(SECOND,45,NOW(3)) WHERE decision_id=?",[q.decision_id]);
      let expiresAtMs:number|undefined;
      if(choice.action==='coordinate'){
        const [lease]=await conn.execute<RowDataPacket[]>(
          'SELECT UNIX_TIMESTAMP(deadline)*1000 expires_at_ms FROM soul_authority_decision WHERE decision_id=?',[q.decision_id]);
        expiresAtMs=Number(lease[0].expires_at_ms);
      }
      await conn.commit();return c.json({decision_id:q.decision_id,action:choice.action,
        ...(expiresAtMs===undefined?{}:{expires_at_ms:expiresAtMs})});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/receipt',zValidator('json',receiptSchema),async c=>{
    const q=c.req.valid('json');
    const [r]=await getDb().execute<ResultSetHeader>("UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,'$.dispatch_outcome',?) WHERE decision_id=? AND character_guid=? AND player_guid=? AND state='claimed'",[q.outcome,q.decision_id,q.character_guid,q.player_guid]);
    return c.json({recorded:r.affectedRows===1,completion_certified:false});
  });
  app.post('/delivery',zValidator('json',deliverySchema),async c=>{
    const q=c.req.valid('json'),conn=await getDb().getConnection();
    try {
      await conn.beginTransaction();
      const [rows]=await conn.execute<RowDataPacket[]>(
        "SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms FROM soul_authority_decision WHERE decision_id=? AND character_guid=? AND player_guid=? FOR UPDATE",
        [q.decision_id,q.character_guid,q.player_guid]);
      const row=rows[0],result=row&&decode(row.result_json);
      if(!row||!result||!['ready','claimed','observed'].includes(row.state)){
        await conn.rollback();return c.json({recorded:false});
      }
      const request=AuthorityRequestSchema.parse(decode(row.request_json));
      if(result.delivery_outcome){
        if(q.native_witness&&(!result.chat_native_delivery||digest(result.chat_native_delivery)!==digest(q.native_witness))){
          await conn.rollback();return c.json({recorded:false,error:'chat_delivery_conflict'},409);
        }
        await conn.rollback();return c.json({recorded:false,already_recorded:true,
          native_delivery_verified:!!result.chat_native_delivery,client_read_certified:false});
      }
      let witness;
      if(q.native_witness){
        const config=jevConfig(),actor=await currentBody(conn,Number(row.soul_id),q.character_guid);
        try{
          if(q.outcome!=='native_accepted'||config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||
            new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(row.soul_id))||!actor||
            actor.boot_id!==q.native_witness.boot_id||actor.native_generation!==q.native_witness.native_generation||
            actor.generation!==q.native_witness.actor_generation||actor.started_ms>q.native_witness.observed_at_ms||
            row.request_hash!==digest(request)||row.snapshot_hash!==digest(request.snapshot))throw Error('chat_delivery_current_body');
          witness=validateChatDelivery(q.native_witness,request,Number(row.created_ms),actor.now_ms);
        }catch{await conn.rollback();return c.json({recorded:false,error:'chat_native_witness_invalid'},409);}
        await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
          '$.chat_native_delivery',CAST(? AS JSON)) WHERE decision_id=?`,[JSON.stringify(witness),q.decision_id]);
        await new ContinuousLifeStore(getDb()).ingest(chatDeliveryEvent(Number(row.soul_id),witness),conn);
      }
      await conn.execute("UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,'$.delivery_outcome',?) WHERE decision_id=?",[q.outcome,q.decision_id]);
      // Save the actual pair exchange only after native transport acceptance.
      // Neither this nor speech itself certifies the promised gameplay outcome.
      if(q.outcome==='native_accepted'&&request.channel==='whisper') {
        await conn.execute("INSERT INTO memory(player_guid,soul_id,speaker,content) VALUES (?,?,'player',?),(?,?,'soul',?)",
          [q.player_guid,row.soul_id,request.message,q.player_guid,row.soul_id,result.say]);
      }
      await conn.commit();return c.json({recorded:true,native_delivery_verified:!!witness,client_read_certified:false});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/coordination-follow',zValidator('json',receiptSchema.omit({outcome:true}).extend({
    native_witness:CoordinationFollowWitnessSchema}).strict()),async c=>{
    const q=c.req.valid('json'),conn=await getDb().getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
        UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision
        WHERE decision_id=? AND character_guid=? AND player_guid=? FOR UPDATE`,[q.decision_id,q.character_guid,q.player_guid]);
      const row=rows[0],result=row&&decode(row.result_json);
      if(result?.native_follow){
        const same=digest(result.native_follow)===digest(q.native_witness);
        await conn.rollback();return c.json({recorded:false,already_recorded:same,native_follow_verified:same},same?200:409);
      }
      try{
        const config=jevConfig(),request=AuthorityRequestSchema.parse(decode(row?.request_json));
        const actor=row&&await currentBody(conn,Number(row.soul_id),q.character_guid);
        if(!row||!['claimed','observed'].includes(row.state)||result?.choice!=='accept'||result?.action!=='coordinate'||
          ![undefined,'issued','unknown'].includes(result.dispatch_outcome)||
          config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||new Set(config.cohort).size!==fixedCohortSize()||
          !config.cohort.includes(Number(row.soul_id))||!actor||actor.boot_id!==q.native_witness.boot_id||
          actor.native_generation!==q.native_witness.native_generation||actor.generation!==q.native_witness.actor_generation||
          actor.started_ms>q.native_witness.started_at_ms||row.request_hash!==digest(request)||row.snapshot_hash!==digest(request.snapshot))
          throw Error('follow_authority_binding');
        validateCoordinationFollow(q.native_witness,request,Number(row.created_ms),Number(row.deadline_ms),actor.now_ms);
      }catch{await conn.rollback();return c.json({recorded:false,error:'native_follow_invalid'},409);}
      // May beat the asynchronous dispatch receipt. Both paths serialize on the
      // same row; later /receipt cannot replace this immutable native outcome.
      await conn.execute(`UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,
        '$.dispatch_outcome','issued','$.native_follow',CAST(? AS JSON)) WHERE decision_id=?`,[JSON.stringify(q.native_witness),q.decision_id]);
      await new ContinuousLifeStore(getDb()).ingest(coordinationFollowEvent(Number(row.soul_id),q.native_witness),conn);
      await conn.commit();return c.json({recorded:true,native_follow_verified:true,reassessment_required:true});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/coordination-attack',zValidator('json',receiptSchema.omit({outcome:true}).extend({
    native_witness:CoordinationAttackWitnessSchema}).strict()),async c=>{
    const q=c.req.valid('json'),conn=await getDb().getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
        UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision
        WHERE decision_id=? AND character_guid=? AND player_guid=? FOR UPDATE`,[q.decision_id,q.character_guid,q.player_guid]);
      const row=rows[0],result=row&&decode(row.result_json);
      if(result?.native_attack){
        const same=digest(result.native_attack)===digest(q.native_witness);
        await conn.rollback();return c.json({recorded:false,already_recorded:same,native_attack_verified:same},same?200:409);
      }
      try{
        const config=jevConfig(),request=AuthorityRequestSchema.parse(decode(row?.request_json));
        const actor=row&&await currentBody(conn,Number(row.soul_id),q.character_guid);
        if(!row||!['claimed','observed'].includes(row.state)||result?.choice!=='accept'||result?.action!=='coordinate'||
          ![undefined,'issued','unknown'].includes(result.dispatch_outcome)||result.native_follow||
          config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||new Set(config.cohort).size!==fixedCohortSize()||
          !config.cohort.includes(Number(row.soul_id))||!actor||actor.boot_id!==q.native_witness.boot_id||
          actor.native_generation!==q.native_witness.native_generation||actor.generation!==q.native_witness.actor_generation||
          actor.started_ms>q.native_witness.started_at_ms||row.request_hash!==digest(request)||row.snapshot_hash!==digest(request.snapshot))
          throw Error('attack_authority_binding');
        validateCoordinationAttack(q.native_witness,request,Number(row.created_ms),Number(row.deadline_ms),actor.now_ms);
      }catch{await conn.rollback();return c.json({recorded:false,error:'native_attack_invalid'},409);}
      // Atomic own-event publication. A later generic /receipt cannot overwrite
      // this observed row, even if its asynchronous dispatch report arrives last.
      await conn.execute(`UPDATE soul_authority_decision SET state='observed',result_json=JSON_SET(result_json,
        '$.dispatch_outcome','issued','$.native_attack',CAST(? AS JSON)) WHERE decision_id=?`,[JSON.stringify(q.native_witness),q.decision_id]);
      await new ContinuousLifeStore(getDb()).ingest(coordinationAttackEvent(Number(row.soul_id),q.native_witness),conn);
      await conn.commit();return c.json({recorded:true,native_attack_verified:true,reassessment_required:true});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/pvp-idle',zValidator('json',PvpIdleSchema),async c=>{
    const db=getDb(),conn=await db.getConnection();
    try{
      await conn.beginTransaction();
      const result=await reconcilePvpIdle(conn,c.req.valid('json'),async(soulId,decisionId,outcome)=>{
        await new ContinuousLifeStore(db).ingest(pvpLifeEvent({soulId,decisionId,
          ...outcome}),conn);
      },completedPvp);
      if('error' in result){await conn.rollback();return c.json(result,409);}
      await conn.commit();return c.json(result);
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/pvp-progress',zValidator('json',pvpProgressSchema),async c=>{
    const q=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
    try{
      await conn.beginTransaction();
      const [rows]=await conn.execute<DecisionRow[]>('SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms FROM soul_authority_decision WHERE decision_id=? FOR UPDATE',[q.decision_id]);
      const row=rows[0],result=row&&decode(row.result_json);
      if(!row || row.character_guid!==q.character_guid || row.player_guid!==q.player_guid ||
        row.snapshot_hash!==digest(q.snapshot) || result?.action!=='queue_warsong' ||
        !['issued','unknown'].includes(result.dispatch_outcome) || result.pvp_phase==='ended_unverified' ||
        (result.pvp_instance && result.pvp_instance!==q.instance_id) ||
        (q.phase==='completed' && !['entered','completed'].includes(result.pvp_phase)) ||
        (result.pvp_phase==='completed' && q.phase!=='completed')){
        await conn.rollback();return c.json({recorded:false},409);
      }
      // A player can leave the battleground before Lua observes WAIT_LEAVE.
      // Reconcile only an exact admitted runtime instance against that actor's
      // bounded native WSG participant receipt; absence remains unresolved.
      if(q.source==='native_pvpstats' &&
        (q.phase!=='completed'||result.pvp_phase!=='entered'||typeof result.pvp_observed_at!=='string'||
          !await completedPvp(conn,q.instance_id,q.character_guid,result.pvp_observed_at))){
        await conn.rollback();return c.json({recorded:false},409);
      }
      if(result.pvp_phase===q.phase){
        await conn.rollback();return c.json({recorded:true,already_recorded:true});
      }
      let nativeWitness;
      if(q.native_witness){
        const config=jevConfig();
        if(q.source!=='native_bg_snapshot'||config.mode!=='hybrid'||config.samplePercent!==0||
          config.cohort.length!==fixedCohortSize()||!config.cohort.includes(Number(row.soul_id))){
          await conn.rollback();return c.json({recorded:false,error:'pvp_witness_scope'},409);
        }
        const actor=await currentBody(conn,Number(row.soul_id),q.character_guid);
        try {
          if(!actor||actor.native_generation!==q.native_witness.native_generation)throw new Error('actor_absent_or_changed');
          nativeWitness=validatePvpNativeWitness(q.native_witness,{characterGuid:q.character_guid,snapshot:q.snapshot,
            instanceId:q.instance_id,phase:q.phase,createdAtMs:Number(row.created_ms),nowMs:Number(actor.now_ms),
            bootId:String(actor.boot_id),bootStartedMs:Number(actor.started_ms),actorGeneration:Number(actor.generation),
            actorOnline:Number(actor.online)===1,actorObservedMs:Number(actor.observed_ms)},result.pvp_native_entry);
        }catch{await conn.rollback();return c.json({recorded:false,error:'pvp_native_witness_invalid'},409);}
        await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,?,CAST(? AS JSON)) WHERE decision_id=?`,
          [q.phase==='entered'?'$.pvp_native_entry':'$.pvp_native_terminal',JSON.stringify(nativeWitness),q.decision_id]);
      }
      await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
        '$.pvp_phase',?,'$.pvp_instance',?,'$.pvp_observed_at',CAST(NOW(3) AS CHAR)) WHERE decision_id=?`,
        [q.phase,q.instance_id,q.decision_id]);
      await new ContinuousLifeStore(db).ingest(pvpLifeEvent({soulId:Number(row.soul_id),
        decisionId:q.decision_id,phase:q.phase,source:q.source,instanceId:q.instance_id,nativeWitness}),conn);
      await conn.commit();return c.json({recorded:true,source:q.source,phase:q.phase});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/auction-purchase-reconcile',zValidator('json',AuctionPurchaseWitnessSchema),async c=>{
    const w=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
    try{
      await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await conn.beginTransaction();
      const [mapping]=await conn.execute<RowDataPacket[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE',[w.character_guid]);
      const config=jevConfig();
      if(!mapping[0]||config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||
        new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(mapping[0].soul_id))){
        await conn.rollback();return c.json({recorded:false,reason:'purchase_outside_fixed_cohort'},409);
      }
      const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
        UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision WHERE decision_id=? FOR UPDATE`,[w.purchase_decision_id]);
      const row=rows[0];
      if(!row||Number(row.soul_id)!==Number(mapping[0].soul_id)||!purchaseMatchesConsent(w,row)||
        row.snapshot_hash!==digest(decode(row.request_json).snapshot)){
        await conn.rollback();return c.json({recorded:false,reason:'purchase_consent_mismatch'},409);
      }
      const result=decode(row.result_json);
      if(result.purchase_phase==='buyer_paid_mail_delivered'){
        if(digest(result.native_purchase)!==digest(w)){
          await conn.rollback();return c.json({recorded:false,reason:'purchase_receipt_conflict'},409);
        }
        await conn.rollback();return c.json({recorded:true,already_recorded:true,phase:result.purchase_phase,
          usable_inventory_verified:false,full_lifecycle_certified:false});
      }
      const [listings]=await conn.execute<RowDataPacket[]>('SELECT * FROM soul_authority_decision WHERE decision_id=?',[w.listing_decision_id]);
      if(!listings[0]||Number(listings[0].soul_id)===Number(row.soul_id)||
        !config.cohort.includes(Number(listings[0].soul_id))||!purchaseMatchesListing(w,listings[0],false)){
        await conn.rollback();return c.json({recorded:false,reason:'purchase_listing_mismatch'},409);
      }
      const actor=await currentBody(conn,Number(row.soul_id),w.character_guid);
      if(!actor||actor.boot_id!==w.boot_id||actor.native_generation!==w.native_generation||Number(actor.generation)!==w.actor_generation||Number(actor.online)!==1||
        Number(actor.observed_ms)>Number(actor.now_ms)||Number(actor.now_ms)-Number(actor.observed_ms)>120000||
        w.observed_at_ms>Number(actor.now_ms)||Number(actor.now_ms)-w.observed_at_ms>300000){
        await conn.rollback();return c.json({recorded:false,reason:'purchase_actor_not_current'},409);
      }
      const snapshot=await purchaseSnapshot(conn,w),outcome=reconcilePurchase(w,snapshot);
      if(outcome.phase!=='buyer_paid_mail_delivered'){
        await conn.rollback();return c.json({recorded:false,...outcome});
      }
      await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
        '$.purchase_phase',?,'$.native_purchase',CAST(? AS JSON),'$.purchase_mail_id',?) WHERE decision_id=?`,
        [outcome.phase,JSON.stringify(w),outcome.mail_id,w.purchase_decision_id]);
      await new ContinuousLifeStore(db).ingest(SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:Number(row.soul_id),
        source:{kind:'system',identity:'authority.auction_purchase',boot_id:w.purchase_decision_id},
        dedupe_key:`auction-purchase:${w.purchase_decision_id}`,kind:'auction.buyer_paid_mail_delivered',
        actor_soul_id:Number(row.soul_id),actor_generation:null,occurred_at_ms:w.observed_at_ms,
        observed_at_ms:snapshot.nowMs,audience:'self',authority:'observed',payload_version:1,
        payload:{authority_decision_id:w.purchase_decision_id,listing_decision_id:w.listing_decision_id,
          native_purchase:w,mail_id:outcome.mail_id,native_payment_and_mail_verified:true,
          usable_inventory_verified:false,full_economy_lifecycle_certified:false,
          available_adapters:[],fresh_choice_required:true}}),conn);
      await conn.commit();return c.json({recorded:true,...outcome});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/auction-pickup-reconcile',zValidator('json',AuctionPickupWitnessSchema),async c=>{
    const w=c.req.valid('json'),db=getDb(),conn=await db.getConnection();
    try{
      await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');await conn.beginTransaction();
      const [mapping]=await conn.execute<RowDataPacket[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE',[w.character_guid]);
      const config=jevConfig();
      if(!mapping[0]||config.mode!=='hybrid'||config.samplePercent!==0||config.cohort.length!==fixedCohortSize()||
        new Set(config.cohort).size!==fixedCohortSize()||!config.cohort.includes(Number(mapping[0].soul_id))){
        await conn.rollback();return c.json({recorded:false,reason:'pickup_outside_fixed_cohort'},409);
      }
      const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
        UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision WHERE decision_id=? FOR UPDATE`,[w.pickup_decision_id]);
      const row=rows[0];
      if(!row||Number(row.soul_id)!==Number(mapping[0].soul_id)||!pickupMatchesConsent(w,row)||
        row.snapshot_hash!==digest(decode(row.request_json).snapshot)){
        await conn.rollback();return c.json({recorded:false,reason:'pickup_consent_mismatch'},409);
      }
      const result=decode(row.result_json);
      if(result.pickup_phase==='buyer_usable_inventory'){
        if(digest(result.native_pickup)!==digest(w)){
          await conn.rollback();return c.json({recorded:false,reason:'pickup_receipt_conflict'},409);
        }
        await conn.rollback();return c.json({recorded:true,already_recorded:true,phase:result.pickup_phase,
          usable_inventory_verified:true,full_lifecycle_certified:false});
      }
      const purchase=await verifiedPickupPurchase(conn,w,Number(row.soul_id));
      if(!purchase){await conn.rollback();return c.json({recorded:false,reason:'pickup_purchase_mismatch'},409);}
      const actor=await currentBody(conn,Number(row.soul_id),w.character_guid);
      if(!actor||actor.boot_id!==w.boot_id||actor.native_generation!==w.native_generation||Number(actor.generation)!==w.actor_generation||Number(actor.online)!==1||
        Number(actor.observed_ms)>Number(actor.now_ms)||Number(actor.now_ms)-Number(actor.observed_ms)>120000||
        w.observed_at_ms>Number(actor.now_ms)||Number(actor.now_ms)-w.observed_at_ms>300000){
        await conn.rollback();return c.json({recorded:false,reason:'pickup_actor_not_current'},409);
      }
      const snapshot=await pickupSnapshot(conn,w),outcome=reconcilePickup(w,snapshot);
      if(outcome.phase!=='buyer_usable_inventory'){await conn.rollback();return c.json({recorded:false,...outcome});}
      await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
        '$.pickup_phase',?,'$.native_pickup',CAST(? AS JSON),'$.purchase_decision_id',?) WHERE decision_id=?`,
        [outcome.phase,JSON.stringify(w),purchase.decision_id,w.pickup_decision_id]);
      await new ContinuousLifeStore(db).ingest(SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:Number(row.soul_id),
        source:{kind:'system',identity:'authority.auction_pickup',boot_id:w.pickup_decision_id},
        dedupe_key:`auction-pickup:${w.pickup_decision_id}`,kind:'auction.buyer_usable_inventory',
        actor_soul_id:Number(row.soul_id),actor_generation:null,occurred_at_ms:w.observed_at_ms,
        observed_at_ms:snapshot.nowMs,audience:'self',authority:'observed',payload_version:1,
        payload:{authority_decision_id:w.pickup_decision_id,listing_decision_id:w.listing_decision_id,
          purchase_decision_id:purchase.decision_id,native_pickup:w,usable_inventory_verified:true,
          full_economy_lifecycle_certified:false,available_adapters:[],fresh_choice_required:true}}),conn);
      await conn.commit();return c.json({recorded:true,...outcome});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  app.post('/auction-reconcile',zValidator('json',z.object({intent_json:AuctionJournalSchema,
    native_collection:AuctionCollectionWitnessSchema.optional(),native_listing:AuctionListingWitnessSchema.optional()}).strict()),async c=>{
    const journal=c.req.valid('json').intent_json,db=getDb(),conn=await db.getConnection();
    try{
      await conn.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await conn.beginTransaction();
      const [mapping]=await conn.execute<RowDataPacket[]>('SELECT soul_id FROM soul_playerbot WHERE character_guid=? FOR UPDATE',[journal.owner]);
      const cohort=jevConfig();
      if(!mapping[0] || cohort.mode!=='hybrid' || cohort.samplePercent!==0 ||
        cohort.cohort.length!==fixedCohortSize() || new Set(cohort.cohort).size!==fixedCohortSize() || !cohort.cohort.includes(Number(mapping[0].soul_id))){
        await conn.rollback();return c.json({recorded:false,reason:'outside_fixed_cohort'},409);
      }
      const [rows]=await conn.execute<RowDataPacket[]>(`SELECT *,FLOOR(UNIX_TIMESTAMP(created_at)) created_seconds
        FROM soul_authority_decision WHERE decision_id=? FOR UPDATE`,[journal.decision_id]);
      const row=rows[0];
      if(!row || Number(row.soul_id)!==Number(mapping[0].soul_id) ||
        !auctionJournalMatches(journal,{...row,created_seconds:Number(row.created_seconds)})){
        await conn.rollback();return c.json({recorded:false,reason:'auction_intent_not_admitted'},409);
      }
      const request=decode(row.request_json),result=decode(row.result_json),intent=EarnedAuctionIntent.parse(journal);
      if(row.snapshot_hash!==digest(request.snapshot) ||
        (result.auction_intent_hash && result.auction_intent_hash!==digest(intent))){
        await conn.rollback();return c.json({recorded:false,reason:'auction_intent_conflict'},409);
      }
      if(['seller_wallet_collected','expired_return_verified'].includes(result.auction_phase)){
        await conn.rollback();return c.json({recorded:true,already_recorded:true,phase:result.auction_phase});
      }
      const prior=result.auction_listing_receipt ? NativeListingReceipt.parse(result.auction_listing_receipt) : undefined;
      const collection=c.req.valid('json').native_collection;
      if(result.auction_phase==='sale_mail_verified'&&result.auction_sale_receipt&&!collection){
        await conn.rollback();return c.json({recorded:true,already_recorded:true,
          phase:result.auction_phase,auction_id:prior?.auction,collection_verified:false});
      }
      if(collection){
        const actor=await currentBody(conn,Number(row.soul_id),journal.owner);
        try{
          if(!prior||!actor||actor.native_generation!==collection.native_generation)throw new Error('missing_collection_binding');
          validateCollectionContext(collection,{boot:actor.boot_id,body:journal.owner,generation:Number(actor.generation),
            online:Number(actor.online)===1,actorObservedMs:Number(actor.observed_ms),nowMs:Number(actor.now_ms)});
        }catch{await conn.rollback();return c.json({recorded:false,reason:'auction_collection_actor_not_current'},409);}
      }
      let collectionChoice:RowDataPacket|undefined;
      if(collection?.collection_decision_id){
        const [choices]=await conn.execute<RowDataPacket[]>(`SELECT *,UNIX_TIMESTAMP(created_at)*1000 created_ms,
          UNIX_TIMESTAMP(deadline)*1000 deadline_ms FROM soul_authority_decision WHERE decision_id=? FOR UPDATE`,
          [collection.collection_decision_id]);
        collectionChoice=choices[0];
        if(!collectionChoice||Number(collectionChoice.soul_id)!==Number(row.soul_id)||
          !collectionMatchesConsent(collection,journal.decision_id,collectionChoice)||
          collectionChoice.snapshot_hash!==digest(decode(collectionChoice.request_json).snapshot)){
          await conn.rollback();return c.json({recorded:false,reason:'auction_collection_consent_mismatch'},409);
        }
      }
      const snapshot=await auctionSnapshot(conn,journal,prior);
      const outcome=reconcileOwnedAuction(intent,snapshot,prior,collection);
      const listing=c.req.valid('json').native_listing;
      let listingRecorded=false;
      if(listing&&result.auction_native_listing&&digest(listing)!==digest(result.auction_native_listing)){
        await conn.rollback();return c.json({recorded:false,reason:'auction_listing_witness_conflict'},409);
      }
      if(listing&&!result.auction_native_listing&&outcome.state==='listing_verified'){
        try{validateListingContext(listing,await currentBody(conn,Number(row.soul_id),journal.owner));}
        catch{await conn.rollback();return c.json({recorded:false,reason:'auction_listing_actor_not_current'},409);}
        if(!listingMatchesOrigin(listing,journal,outcome.receipt)){
          await conn.rollback();return c.json({recorded:false,reason:'auction_listing_origin_mismatch'},409);
        }
        if(snapshot.sellerWalletCopper!==listing.wallet_after_copper){
          await conn.rollback();return c.json({recorded:false,phase:'listing_wallet_persistence_unconfirmed'});
        }
        await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
          '$.auction_native_listing',CAST(? AS JSON),'$.auction_listing_journal',CAST(? AS JSON)) WHERE decision_id=?`,
          [JSON.stringify(listing),JSON.stringify(journal),journal.decision_id]);
        await new ContinuousLifeStore(db).ingest(SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:Number(row.soul_id),
          source:{kind:'system',identity:'authority.auction',boot_id:journal.decision_id},
          dedupe_key:`auction:${journal.decision_id}:native_listing_verified`,kind:'auction.native_listing_verified',
          actor_soul_id:Number(row.soul_id),actor_generation:null,occurred_at_ms:listing.observed_at_ms,
          observed_at_ms:snapshot.nowMs??snapshot.now*1000,audience:'self',authority:'observed',payload_version:1,
          payload:{authority_decision_id:journal.decision_id,native_listing:listing,native_origin:journal.native_origin,
            auction_id:listing.auction_id,listing_custody_and_deposit_verified:true,
            full_economy_lifecycle_certified:false,available_adapters:[],fresh_choice_required:true}}),conn);
        listingRecorded=true;
      }
      if(result.auction_phase===outcome.state&&!(outcome.state==='sale_mail_verified'&&!result.auction_sale_receipt)){
        if(listingRecorded)await conn.commit();else await conn.rollback();
        return c.json({recorded:true,already_recorded:!listingRecorded,phase:outcome.state,auction_id:prior?.auction,
          native_listing_verified:listingRecorded||Boolean(result.auction_native_listing)});
      }
      const event=auctionOutcomeEvent(Number(row.soul_id),journal,outcome,snapshot.nowMs??snapshot.now*1000,prior?.auction);
      if(!event){await conn.rollback();return c.json({recorded:false,phase:outcome.state});}
      // Deduplication and own-inbox delivery share this transaction. No economic
      // dispatch, retry, listing renewal, buyer action or model call occurs here.
      await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
        '$.auction_intent_hash',?,'$.auction_phase',?,'$.auction_listing_receipt',CAST(? AS JSON),
        '$.auction_collection_receipt',CAST(? AS JSON)) WHERE decision_id=?`,
        [digest(intent),outcome.state,JSON.stringify(outcome.state==='listing_verified'?outcome.receipt:prior),
          JSON.stringify(outcome.state==='seller_wallet_collected'?outcome.native_collection:null),journal.decision_id]);
      if(outcome.state==='sale_mail_verified')await conn.execute(`UPDATE soul_authority_decision
        SET result_json=JSON_SET(result_json,'$.auction_sale_receipt',CAST(? AS JSON)) WHERE decision_id=?`,
        [JSON.stringify(outcome),journal.decision_id]);
      if(outcome.state==='seller_wallet_collected'&&collectionChoice){
        await conn.execute(`UPDATE soul_authority_decision SET result_json=JSON_SET(result_json,
          '$.collection_phase','seller_wallet_collected','$.native_collection',CAST(? AS JSON)) WHERE decision_id=?`,
          [JSON.stringify(collection),collectionChoice.decision_id]);
        await new ContinuousLifeStore(db).ingest(SoulLifeEventSchema.parse({event_id:crypto.randomUUID(),soul_id:Number(row.soul_id),
          source:{kind:'system',identity:'authority.auction_collection',boot_id:collectionChoice.decision_id},
          dedupe_key:`auction-collection:${collectionChoice.decision_id}`,kind:'auction.collection_settled',
          actor_soul_id:Number(row.soul_id),actor_generation:null,occurred_at_ms:collection!.observed_at_ms,
          observed_at_ms:snapshot.nowMs??snapshot.now*1000,audience:'self',authority:'observed',payload_version:1,
          payload:{authority_decision_id:collectionChoice.decision_id,listing_decision_id:journal.decision_id,
            native_collection:collection,collection_consent_verified:true,full_economy_lifecycle_certified:false,
            available_adapters:[],fresh_choice_required:true}}),conn);
      }
      await new ContinuousLifeStore(db).ingest(event,conn);
      await conn.commit();return c.json({recorded:true,phase:outcome.state,
        auction_id:outcome.state==='listing_verified'?outcome.receipt.auction:prior?.auction,full_lifecycle_certified:false});
    }catch(e){await conn.rollback();throw e;}finally{conn.release();}
  });
  return app;
}
