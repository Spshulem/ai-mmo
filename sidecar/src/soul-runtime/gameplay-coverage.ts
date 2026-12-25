import type { Pool, RowDataPacket } from "mysql2/promise";
import { jevConfig, fixedCohortSize } from "../jev.ts";
import { validateDuelTerminal, type DuelExecutionBinding } from "./continuous-duel-receipt.ts";
import { lifeDigest, SoulLifeDecisionSchema, SoulLifeEventSchema } from "./continuous-life.ts";
import { DuelPeerObservationSchema } from "./continuous-duel.ts";
import { PvpNativeWitnessSchema, pvpScoreContribution } from "./pvp-witness.ts";
import { AuctionCollectionWitnessSchema } from "./auction-collection.ts";
import { collectionMatchesConsent } from "./auction-collection-choice.ts";
import { AuctionPurchaseWitnessSchema,purchaseMatchesConsent } from './auction-purchase.ts';
import { AuctionPickupWitnessSchema,pickupMatchesConsent } from './auction-pickup.ts';
import { digest } from "./authority.ts";
import {AuctionJournalSchema,auctionJournalMatches} from './auction-reconciliation.ts';
import {AuctionListingWitnessSchema,listingMatchesOrigin} from './auction-listing.ts';
import {NativeListingReceipt,EarnedAuctionIntent} from '../owned-auction-receipt.ts';
import {joinAuctionSettlements,type SettlementStages} from './auction-settlement.ts';
import {inspectChatDeliveries} from './chat-delivery.ts';
import {inspectNativeTime} from './native-time.ts';
import {inspectQuestLifecycles} from './quest-lifecycle.ts';
import {inspectGatheringLifecycles} from './gathering-lifecycle.ts';
import {inspectRecoveryLifecycle} from './recovery-evidence.ts';
import {inspectDungeonLifecycles} from './dungeon-lifecycle.ts';
import {inspectCoordinationAttacks,type summarizeCoordinationAttacks} from './coordination-attack.ts';

const LIMIT = 1000;
const decode = (v: any): any => typeof v === "string" ? JSON.parse(v) : v;
export interface CoverageWindow { fromMs: number; toMs: number; bootId: string; cohort: number[] }
type Row = Record<string, any>;

/** Immutable lease/pair markers and BOTH independently committed consents are
 * checked again here. A terminal count or one soul's peer claim is insufficient. */
function duelWitness(row: Row, window: CoverageWindow) {
  const pair = decode(decode(row.pair_detail)?.pair_json);
  const binding = pair?.bindings?.find((b: DuelExecutionBinding) => b.leaseId === row.lease_id) as DuelExecutionBinding | undefined;
  const decision = SoulLifeDecisionSchema.parse(decode(row.consent_json));
  const event = SoulLifeEventSchema.parse(decode(row.event_json));
  const marker = decode(row.dispatch_detail);
  const observedPeer = DuelPeerObservationSchema.parse(decode(row.trigger_payload)?.duel_observations
    ?.find((o: Row) => o.peer_character_guid === binding?.peerCharacterGuid));
  if (!binding || pair.bindings.length !== 2 || pair.pair_id !== binding.pairId || marker?.pair_id !== pair.pair_id ||
      ![row.issued_ms,row.expiry_ms,row.consent_ms,row.trigger_ms,row.dispatch_ms].map(Number).every(Number.isSafeInteger) ||
      binding.issuedAtMs < window.fromMs || binding.issuedAtMs > window.toMs ||
      binding.bootId !== window.bootId || binding.bootId !== row.boot_id || !window.cohort.includes(binding.soulId) ||
      binding.soulId !== Number(row.soul_id) || binding.characterGuid !== Number(row.character_guid) ||
      binding.peerCharacterGuid !== Number(row.target_id) || binding.actorGeneration !== Number(row.actor_generation) ||
      binding.activityId !== row.activity_id || binding.activityVersion !== Number(row.activity_version) ||
      binding.issuedAtMs !== Number(row.issued_ms) || binding.expiresAtMs !== Number(row.expiry_ms) ||
      row.consent_model !== "gpt-5.6-luna" || row.parent_id !== row.decision_id ||
      decision.decision_id !== row.decision_id || decision.activity?.activity_id !== binding.activityId ||
      decision.activity?.adapter !== "duel" || decision.disposition !== "commit" ||
      lifeDigest(decision.activity.scope) !== lifeDigest(decode(row.plan_scope)) ||
      decision.activity.scope.participant_soul_ids.length !== 1 || decision.activity.scope.participant_soul_ids[0] !== binding.peerSoulId ||
      decision.activity.scope.target_ids.length !== 1 || decision.activity.scope.target_ids[0] !== binding.peerCharacterGuid ||
      !decision.evidence.includes(row.trigger_id) ||
      observedPeer.boot_id !== binding.bootId || observedPeer.soul_id !== binding.soulId || observedPeer.peer_soul_id !== binding.peerSoulId ||
      observedPeer.character_guid !== binding.characterGuid || observedPeer.actor_generation !== binding.actorGeneration ||
      observedPeer.peer_actor_generation !== binding.peerActorGeneration || observedPeer.native_generation !== binding.nativeGeneration ||
      observedPeer.peer_native_generation !== binding.peerNativeGeneration || observedPeer.map_id !== binding.mapId ||
      observedPeer.actor_phase_mask !== binding.actorPhaseMask || observedPeer.peer_phase_mask !== binding.peerPhaseMask ||
      Number(row.consent_ms) > binding.issuedAtMs || Number(row.consent_ms) < Number(row.trigger_ms) ||
      binding.issuedAtMs - Number(row.consent_ms) > 300_000 || row.trigger_boot !== binding.bootId ||
      Number(row.trigger_generation) !== binding.actorGeneration || Number(row.trigger_actor) !== binding.soulId ||
      row.trigger_source !== "worldserver.quest" || row.trigger_kind !== "native" ||
      row.trigger_authority !== "observed" || row.state !== "completed" || event.kind !== "duel.completed" ||
      event.occurred_at_ms < window.fromMs || event.observed_at_ms > window.toMs) throw new Error("duel_audit_binding");
  return { binding: { ...binding, dispatchAuthorizedAtMs: Number(row.dispatch_ms) }, event,
    reassessed: Number(row.reassessed_ms) >= event.observed_at_ms && Number(row.reassessed_ms) <= window.toMs };
}

export function summarizeGameplayCoverage(input: { window: CoverageWindow; duels: Row[]; battlegrounds: Row[]; auctions: Row[]; purchases?:Row[]; pickups?:Row[];
  attackEvidence?:ReturnType<typeof summarizeCoordinationAttacks>;
  /** Row counts as returned by SQL, before boot filtering drops the LIMIT+1 sentinel. */
  queried?:{battlegrounds:number;auctions:number;purchases:number;pickups:number} }) {
  const { window } = input;
  if (!Number.isSafeInteger(window.fromMs) || !Number.isSafeInteger(window.toMs) || window.fromMs >= window.toMs ||
      window.toMs - window.fromMs > 86_400_000 || window.cohort.length !== fixedCohortSize() || new Set(window.cohort).size !== fixedCohortSize() ||
      window.cohort.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("invalid_coverage_window");
  const witnesses = new Map<string, ReturnType<typeof duelWitness>>(), duplicates = new Set<string>();
  let rejected = 0, pairs = 0, reassessedPairs = 0, duelElapsedMs = 0;
  for (const row of input.duels.slice(0, LIMIT)) {
    try { const witness = duelWitness(row, window);
      if (witnesses.has(witness.binding.leaseId)) duplicates.add(witness.binding.leaseId);
      witnesses.set(witness.binding.leaseId, witness); }
    catch { if (row.state === "completed") rejected++; }
  }
  const seen = new Set<string>();
  const settlementStages:SettlementStages={listings:[],collections:[],purchases:[],pickups:[]};
  for (const a of witnesses.values()) {
    const b = witnesses.get(a.binding.peerLeaseId);
    if (!b || duplicates.has(a.binding.leaseId) || duplicates.has(b.binding.leaseId) || seen.has(a.binding.pairId)) continue;
    try {
      const receipts = validateDuelTerminal({ event: a.event, bindings: [a.binding, b.binding], nowMs: window.toMs });
      const reciprocal = validateDuelTerminal({ event: b.event, bindings: [b.binding, a.binding], nowMs: window.toMs });
      if (lifeDigest(receipts[0]) !== lifeDigest(reciprocal[1]) || lifeDigest(receipts[1]) !== lifeDigest(reciprocal[0]))
        throw new Error("different_duel_results");
      seen.add(a.binding.pairId); pairs++;
      if (a.reassessed && b.reassessed) reassessedPairs++;
      // Elapsed duel participation is useful evidence, but includes unmeasured
      // idle time. Never call it productive action time.
      duelElapsedMs += receipts.reduce((sum, r) => sum + r.ended_at_ms - r.started_at_ms, 0);
    } catch { rejected++; }
  }
  const bg = { accepted: 0, dispatched: 0, entered: 0, native_end_observed: 0, persisted_result_projected: 0, reassessed: 0,
    boot_body_bound_score_results: 0, combat_participants: 0, rejected_score_witnesses: 0,
    grounded_callout_matches:0,joined_reassessed_match_lifecycles:0 };
  const ah = { accepted: 0, dispatched: 0, earned_listing: 0, buyer_delivery_and_available_seller_mail: 0, reassessed: 0,
    native_boot_body_listings:0,listing_reassessed:0,rejected_listing_witnesses:0,
    native_seller_wallet_collections: 0, collection_reassessed: 0, rejected_collection_witnesses: 0,
    independently_consented_collections: 0, independent_collection_reassessed: 0,
    buyer_choices:0,buyer_dispatches:0,need_grounded_native_purchases:0,purchase_reassessed:0,rejected_purchase_witnesses:0,
    pickup_choices:0,pickup_dispatches:0,native_usable_inventory_pickups:0,pickup_reassessed:0,rejected_pickup_witnesses:0 };
  for (const row of input.battlegrounds.slice(0, LIMIT)) {
    if (row.choice !== "accept" || row.action !== "queue_warsong") continue;
    bg.accepted++;
    if (!["issued", "unknown"].includes(row.dispatch)) continue;
    bg.dispatched++;
    if (!(Number(row.instance_id) > 0) || !Number(row.entered)) continue;
    bg.entered++;
    if (row.phase !== "completed" || !Number(row.completed)) continue;
    bg.native_end_observed++;
    if (Number(row.persisted_result)) bg.persisted_result_projected++;
    if (Number(row.reassessed)) bg.reassessed++;
    if(row.native_entry || row.native_terminal){
      try{
        const entry=PvpNativeWitnessSchema.parse(decode(row.native_entry));
        const terminal=PvpNativeWitnessSchema.parse(decode(row.native_terminal));
        const snapshot=String(row.request_snapshot??'').split(':');
        if(!window.cohort.includes(Number(row.soul_id)) || entry.boot_id!==window.bootId ||
          entry.character_guid!==Number(row.character_guid) || entry.instance_id!==Number(row.instance_id) ||
          !Number.isSafeInteger(Number(row.created_ms)) || Number(row.created_ms)<window.fromMs ||
          entry.observed_at_ms<Number(row.created_ms) || terminal.observed_at_ms>window.toMs ||
          Number(snapshot[0])!==entry.native_generation || Number(snapshot[1])!==entry.character_guid)
          throw new Error('score_window_binding');
        const contribution=pvpScoreContribution(entry,terminal);
        bg.boot_body_bound_score_results++;
        if(contribution.combat_participation_observed)bg.combat_participants++;
        // A nearby callout or another match's scoreboard cannot close this
        // gate. Join this participant's own committed damage reassessment to
        // the exact boot/body/generations/map/instance and entry-terminal window.
        const linked=input.attackEvidence?.links.some(({soulId,w,scope})=>soulId===Number(row.soul_id)&&
          w.boot_id===entry.boot_id&&w.character_guid===entry.character_guid&&
          w.actor_generation===entry.actor_generation&&w.native_generation===entry.native_generation&&
          scope.map_id===489&&scope.instance_id===entry.instance_id&&w.observed_at_ms>=entry.observed_at_ms&&
          w.started_at_ms>=entry.observed_at_ms&&w.damage_at_ms<terminal.observed_at_ms&&
          w.damage<=contribution.damage_done);
        if(linked)bg.grounded_callout_matches++;
        if(linked&&contribution.combat_participation_observed&&Number(row.native_entry_projected)===1&&
          Number(row.native_terminal_reassessed)===1)bg.joined_reassessed_match_lifecycles++;
      }catch{bg.rejected_score_witnesses++;}
    }
  }
  for (const row of input.auctions.slice(0, LIMIT)) {
    if (row.choice !== "accept" || row.action !== "list_auction") continue;
    ah.accepted++;
    if (!["issued", "unknown"].includes(row.dispatch)) continue;
    ah.dispatched++;
    if (!row.intent_hash || !Number(row.listed)) continue;
    ah.earned_listing++;
    const listingResult=decode(row.result_json??{});
    if(listingResult.auction_native_listing){
      try{
        const w=AuctionListingWitnessSchema.parse(listingResult.auction_native_listing);
        const j=AuctionJournalSchema.parse(JSON.stringify(listingResult.auction_listing_journal));
        const receipt=NativeListingReceipt.parse(listingResult.auction_listing_receipt);
        if(!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
          w.observed_at_ms<window.fromMs||w.observed_at_ms>window.toMs||
          !Number(row.native_listing_projected)||!auctionJournalMatches(j,{...row,created_seconds:Number(row.created_seconds)})||
          !listingMatchesOrigin(w,j,receipt)||row.snapshot_hash!==digest(decode(row.request_json).snapshot)||
          row.intent_hash!==digest(EarnedAuctionIntent.parse(j)))throw Error('listing_window_or_origin_binding');
        ah.native_boot_body_listings++;
        if(Number(row.listing_reassessed))ah.listing_reassessed++;
        settlementStages.listings.push({id:row.decision_id,soul:Number(row.soul_id),w,
          reassessed:Number(row.listing_reassessed)===1});
      }catch{ah.rejected_listing_witnesses++;}
    }
    if (!["sale_mail_verified", "seller_wallet_collected"].includes(row.phase) ||
        (!Number(row.sale_mail) && !Number(row.collection_event))) continue;
    ah.buyer_delivery_and_available_seller_mail++;
    if (Number(row.reassessed)) ah.reassessed++;
    if(row.phase === "seller_wallet_collected" && Number(row.collection_event)) {
      try {
        const w=AuctionCollectionWitnessSchema.parse(decode(row.native_collection));
        if(!window.cohort.includes(Number(row.soul_id)) || w.boot_id!==window.bootId ||
          w.character_guid!==Number(row.character_guid) || w.observed_at_ms<window.fromMs ||
          w.observed_at_ms>window.toMs || !Number(row.collection_witness_projected)) throw new Error('collection_window_binding');
        ah.native_seller_wallet_collections++;
        if(Number(row.collection_reassessed))ah.collection_reassessed++;
        const choice=row.collection_choice;
        if(choice&&Number(choice.soul_id)===Number(row.soul_id)&&Number(choice.terminal_projected)&&
          collectionMatchesConsent(w,row.decision_id,choice)&&
          choice.snapshot_hash===digest(decode(choice.request_json).snapshot)&&
          lifeDigest(decode(choice.result_json).native_collection)===lifeDigest(w)){
          ah.independently_consented_collections++;
          if(Number(choice.reassessed))ah.independent_collection_reassessed++;
          settlementStages.collections.push({listingId:row.decision_id,soul:Number(row.soul_id),w,
            reassessed:Number(row.collection_reassessed)===1,choiceReassessed:Number(choice.reassessed)===1,
            sale:listingResult.auction_sale_receipt??{}});
        }
      }catch{ah.rejected_collection_witnesses++;}
    }
  }
  for(const row of (input.purchases??[]).slice(0,LIMIT)){
    try{
      const result=decode(row.result_json);
      if(result?.choice!=='accept'||result.action!=='buy_auction')continue;
      ah.buyer_choices++;
      if(['issued','unknown'].includes(result.dispatch_outcome))ah.buyer_dispatches++;
      if(!result.native_purchase)continue; // Missing evidence is not a rejected witness.
      const w=AuctionPurchaseWitnessSchema.parse(result.native_purchase);
      if(!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
        w.observed_at_ms<window.fromMs||w.observed_at_ms>window.toMs||
        result.purchase_phase!=='buyer_paid_mail_delivered'||!Number(row.terminal_projected)||
        !purchaseMatchesConsent(w,row)||row.snapshot_hash!==digest(decode(row.request_json).snapshot))
        throw new Error('purchase_window_or_consent_binding');
      ah.need_grounded_native_purchases++;
      if(Number(row.reassessed))ah.purchase_reassessed++;
      settlementStages.purchases.push({soul:Number(row.soul_id),w,mailId:result.purchase_mail_id,
        reassessed:Number(row.reassessed)===1});
    }catch{ah.rejected_purchase_witnesses++;}
  }
  for(const row of (input.pickups??[]).slice(0,LIMIT)){
    try{
      const result=decode(row.result_json);
      if(result?.choice!=='accept'||result.action!=='take_auction_item')continue;
      ah.pickup_choices++;
      if(['issued','unknown'].includes(result.dispatch_outcome))ah.pickup_dispatches++;
      if(!result.native_pickup)continue;
      const w=AuctionPickupWitnessSchema.parse(result.native_pickup);
      if(!window.cohort.includes(Number(row.soul_id))||w.boot_id!==window.bootId||
        w.observed_at_ms<window.fromMs||w.observed_at_ms>window.toMs||
        result.pickup_phase!=='buyer_usable_inventory'||!Number(row.terminal_projected)||
        !pickupMatchesConsent(w,row)||row.snapshot_hash!==digest(decode(row.request_json).snapshot))
        throw new Error('pickup_window_or_consent_binding');
      ah.native_usable_inventory_pickups++;
      if(Number(row.reassessed))ah.pickup_reassessed++;
      settlementStages.pickups.push({soul:Number(row.soul_id),w,reassessed:Number(row.reassessed)===1});
    }catch{ah.rejected_pickup_witnesses++;}
  }
  const truncated = { duel: input.duels.length > LIMIT, battleground: (input.queried?.battlegrounds??input.battlegrounds.length) > LIMIT,
    auction: (input.queried?.auctions??input.auctions.length) > LIMIT,
    auction_purchase:(input.queried?.purchases??(input.purchases??[]).length)>LIMIT,
    auction_pickup:(input.queried?.pickups??(input.pickups??[]).length)>LIMIT };
  const auctionTruncated=truncated.auction||truncated.auction_purchase||truncated.auction_pickup;
  const settlements=joinAuctionSettlements(settlementStages);
  return { captured_at: new Date(window.toMs).toISOString(), window_start: new Date(window.fromMs).toISOString(),
    window_end: new Date(window.toMs).toISOString(), cohort_size: fixedCohortSize(), native_boot_id: window.bootId,
    coverage_version: 1, bounded_row_limit: LIMIT, truncated, exact_head_gameplay_certified: false,
    duel: { status: reassessedPairs ? "native_lifecycle_observed" : "unverified", leases: Math.min(input.duels.length, LIMIT),
      reciprocal_native_completions: pairs, both_reassessed: reassessedPairs, rejected_completion_witnesses: rejected,
      next_gate: reassessedPairs ? "exact_head_and_sustained_window_verification" : "two_luna_consents_bilateral_native_result_and_both_reassessments" },
    battleground: { status: bg.joined_reassessed_match_lifecycles&&!truncated.battleground&&
      !input.attackEvidence?.truncated&&!input.attackEvidence?.rejected_witnesses&&bg.rejected_score_witnesses===0
      ? "native_lifecycle_observed" : "coverage_gap", ...bg,
      missing_witnesses: [...(bg.boot_body_bound_score_results ? [] : ["native_boot_and_body_bound_match_receipt"]),
        ...(bg.combat_participants ? [] : ["combat_or_objective_participation"]),
        ...(bg.grounded_callout_matches?[]:["grounded_callout_to_action"]),
        ...(bg.grounded_callout_matches&&!bg.joined_reassessed_match_lifecycles?["same_match_native_events_and_own_reassessment"]:[])] },
    auction_settlement: { status: settlements.joined_settlements_all_reassessed&&!auctionTruncated ? "native_lifecycle_observed" : "coverage_gap", ...ah,...settlements,
      missing_witnesses: [...(ah.need_grounded_native_purchases?[]:["buyer_need_and_funded_purchase"]),
        ...(ah.native_usable_inventory_pickups?[]:["independently_chosen_buyer_mail_pickup_and_usable_inventory"]),
        ...(ah.native_usable_inventory_pickups&&!ah.pickup_reassessed?["buyer_pickup_reassessment"]:[]),
        ...(ah.need_grounded_native_purchases&&!ah.purchase_reassessed?["buyer_purchase_reassessment"]:[]),
        ...(ah.native_seller_wallet_collections ? [] : ["seller_wallet_collection_and_net_fee_receipt"]),
        ...(ah.native_boot_body_listings?[]:["native_listing_boot_body_attribution"]),
        ...(ah.native_boot_body_listings&&!ah.listing_reassessed?["native_listing_reassessment"]:[]),
        ...(settlements.joined_settlements_all_reassessed?[]:["joined_single_auction_settlement_and_all_reassessments"]),
        ...(ah.independently_consented_collections?[]:["independent_collection_choice"]),
        ...(ah.independently_consented_collections&&!ah.independent_collection_reassessed?["collection_choice_reassessment"]:[])] },
    productive_action_hours: { status: "coverage_gap", productive_hours: null,
      observed_duel_elapsed_soul_hours: duelElapsedMs / 3_600_000,
      fixed_cohort_wall_clock_capacity_hours: window.cohort.length * (window.toMs - window.fromMs) / 3_600_000,
      denominator_definition: `${fixedCohortSize()} fixed cohort souls times window duration; not proof of online or eligible time`,
      sustained_window_hours: (window.toMs - window.fromMs) / 3_600_000,
      missing_witnesses: ["native_productive_intervals_with_idle_exclusion", "online_and_eligible_time_coverage", "complete_24_hour_same_revision_window"],
      lease_time_or_uptime_counted_as_productive: false },
  };
}

export const DUEL_COVERAGE_SQL = `SELECT l.*, UNIX_TIMESTAMP(l.issued_at)*1000 issued_ms,
  UNIX_TIMESTAMP(l.expires_at)*1000 expiry_ms, d.model consent_model, d.result_json consent_json,
  UNIX_TIMESTAMP(d.committed_at)*1000 consent_ms, p.scope_json plan_scope,p.parent_decision_id parent_id,
  t.event_id trigger_id,t.payload_json trigger_payload,t.occurred_at_ms trigger_ms,t.source_boot_id trigger_boot,t.actor_generation trigger_generation,
  t.actor_soul_id trigger_actor,t.source_identity trigger_source,t.source_kind trigger_kind,t.authority trigger_authority,
  claim.detail_json pair_detail, dispatch.detail_json dispatch_detail, UNIX_TIMESTAMP(dispatch.occurred_at)*1000 dispatch_ms,
  JSON_OBJECT('event_id',e.event_id,'soul_id',l.soul_id,'source',JSON_OBJECT('kind',e.source_kind,
    'identity',e.source_identity,'boot_id',e.source_boot_id),'dedupe_key',e.dedupe_key,'kind',e.event_kind,
    'actor_soul_id',e.actor_soul_id,'actor_generation',e.actor_generation,'occurred_at_ms',e.occurred_at_ms,
    'observed_at_ms',e.observed_at_ms,'audience',e.audience,'authority',e.authority,'payload_version',e.payload_version,
    'payload',e.payload_json) event_json,
  (SELECT MAX(UNIX_TIMESTAMP(r.committed_at)*1000) FROM soul_life_decision r
    WHERE r.trigger_event_id=e.event_id AND r.soul_id=l.soul_id AND r.state='committed'
      AND r.model='gpt-5.6-luna' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))) reassessed_ms
  FROM soul_activity_execution_lease l JOIN soul_life_decision d ON d.decision_id=l.decision_id
    AND d.soul_id=l.soul_id AND d.state='committed'
  JOIN soul_activity_plan p ON p.activity_id=l.activity_id AND p.version=l.activity_version AND p.soul_id=l.soul_id
  JOIN soul_life_event t ON t.event_id=d.trigger_event_id
  LEFT JOIN soul_life_event e ON e.event_id=l.terminal_event_id
  LEFT JOIN soul_activity_event claim ON claim.correlation_id=l.lease_id AND claim.soul_id=l.soul_id AND claim.event_type='duel.pair.claimed'
  LEFT JOIN soul_activity_event dispatch ON dispatch.correlation_id=l.lease_id AND dispatch.soul_id=l.soul_id AND dispatch.event_type='duel.pair.dispatch_authorized'
  WHERE l.adapter='duel' AND l.boot_id=? AND l.soul_id IN (?) AND l.issued_at>=FROM_UNIXTIME(?/1000)
    AND l.issued_at<=FROM_UNIXTIME(?/1000) ORDER BY l.issued_at,l.lease_id LIMIT 1001`;

export const AUTHORITY_COVERAGE_SQL = `SELECT d.decision_id,d.soul_id,d.character_guid,d.player_guid,d.state,
  d.snapshot_hash,d.request_json,d.result_json,FLOOR(UNIX_TIMESTAMP(d.created_at)) created_seconds,UNIX_TIMESTAMP(d.created_at)*1000 created_ms,
  JSON_UNQUOTE(JSON_EXTRACT(d.request_json,'$.snapshot')) request_snapshot,
  JSON_EXTRACT(d.result_json,'$.pvp_native_entry') native_entry,
  JSON_EXTRACT(d.result_json,'$.pvp_native_terminal') native_terminal,
  JSON_EXTRACT(d.result_json,'$.auction_collection_receipt') native_collection,
  JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.choice')) choice, JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.action')) action,
  JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.dispatch_outcome')) dispatch,
  JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.pvp_phase')) phase,
  JSON_EXTRACT(d.result_json,'$.pvp_instance') instance_id,
  JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.auction_intent_hash')) intent_hash,
  JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.auction_phase')) auction_phase,
  MAX(e.event_kind='pvp.entered') entered, MAX(e.event_kind='pvp.completed') completed,
  MAX(e.event_kind='pvp.entered' AND JSON_EXTRACT(e.payload_json,'$.native_match_witness')=JSON_EXTRACT(d.result_json,'$.pvp_native_entry')) native_entry_projected,
  MAX(e.event_kind='pvp.completed' AND JSON_EXTRACT(e.payload_json,'$.native_match_witness')=JSON_EXTRACT(d.result_json,'$.pvp_native_terminal') AND EXISTS
    (SELECT 1 FROM soul_life_decision r WHERE r.trigger_event_id=e.event_id AND r.soul_id=d.soul_id
      AND r.state='committed' AND r.model='gpt-5.6-luna' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=? AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id)))) native_terminal_reassessed,
  MAX(e.event_kind='pvp.completed' AND JSON_EXTRACT(e.payload_json,'$.persisted_match_receipt_verified')=TRUE) persisted_result,
  MAX(e.event_kind='auction.listing_verified') listed, MAX(e.event_kind='auction.sale_mail_verified') sale_mail,
  MAX(e.event_kind='auction.native_listing_verified' AND JSON_EXTRACT(e.payload_json,'$.listing_custody_and_deposit_verified')=TRUE
    AND JSON_EXTRACT(e.payload_json,'$.native_listing')=JSON_EXTRACT(d.result_json,'$.auction_native_listing')
    AND JSON_EXTRACT(e.payload_json,'$.native_origin')=JSON_EXTRACT(d.result_json,'$.auction_listing_journal.native_origin')) native_listing_projected,
  MAX(e.event_kind='auction.native_listing_verified' AND EXISTS
    (SELECT 1 FROM soul_life_decision r WHERE r.trigger_event_id=e.event_id AND r.soul_id=d.soul_id
      AND r.state='committed' AND r.model='gpt-5.6-luna' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=?)) listing_reassessed,
  MAX(e.event_kind='auction.seller_wallet_collected') collection_event,
  MAX(e.event_kind='auction.seller_wallet_collected' AND JSON_EXTRACT(e.payload_json,'$.wallet_collection_verified')=TRUE
    AND JSON_EXTRACT(e.payload_json,'$.native_collection')=JSON_EXTRACT(d.result_json,'$.auction_collection_receipt')) collection_witness_projected,
  MAX(e.event_kind='auction.seller_wallet_collected' AND EXISTS
    (SELECT 1 FROM soul_life_decision r WHERE r.trigger_event_id=e.event_id AND r.soul_id=d.soul_id
      AND r.state='committed' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND r.model='gpt-5.6-luna' AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=?)) collection_reassessed,
  MAX(e.event_kind IN ('pvp.completed','auction.sale_mail_verified','auction.seller_wallet_collected') AND EXISTS
    (SELECT 1 FROM soul_life_decision r WHERE r.trigger_event_id=e.event_id AND r.soul_id=d.soul_id
      AND r.state='committed' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND r.model='gpt-5.6-luna' AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=?)) reassessed
  FROM soul_authority_decision d
  LEFT JOIN soul_life_event e ON e.source_kind='system' AND e.source_identity=? AND e.source_boot_id=d.decision_id
    AND e.actor_soul_id=d.soul_id AND e.authority='observed' AND e.audience='self'
    AND JSON_UNQUOTE(JSON_EXTRACT(e.payload_json,'$.authority_decision_id'))=d.decision_id
    AND e.observed_at_ms>=UNIX_TIMESTAMP(d.created_at)*1000 AND e.observed_at_ms<=?
    AND (e.source_identity='authority.auction' OR JSON_EXTRACT(e.payload_json,'$.instance_id')=JSON_EXTRACT(d.result_json,'$.pvp_instance'))
  WHERE d.soul_id IN (?) AND JSON_UNQUOTE(JSON_EXTRACT(d.result_json,'$.action'))=?
    AND d.created_at>=FROM_UNIXTIME(?/1000) AND d.created_at<=FROM_UNIXTIME(?/1000)
  GROUP BY d.decision_id ORDER BY d.created_at,d.decision_id LIMIT 1001`;

/** Read-only; no model calls, receipt writes, gameplay dispatch or rearming. */
export async function inspectGameplayCoverage(db: Pick<Pool, "query">, config = jevConfig()) {
  if (config.mode !== "hybrid" || config.samplePercent !== 0 || config.cohort.length !== fixedCohortSize() || new Set(config.cohort).size !== fixedCohortSize())
    throw new Error("fixed100_zero_outside_required");
  const [runtime] = await db.query<RowDataPacket[]>("SELECT boot_id,started_ms,UNIX_TIMESTAMP(NOW(3))*1000 now_ms FROM soul_native_runtime WHERE singleton=1");
  if (!runtime[0]) throw new Error("native_runtime_unavailable");
  const toMs = Number(runtime[0].now_ms), fromMs = toMs - 86_400_000;
  const window = { fromMs, toMs, bootId: String(runtime[0].boot_id), cohort: config.cohort };
  const [duels] = await db.query<RowDataPacket[]>(DUEL_COVERAGE_SQL, [window.bootId, config.cohort, fromMs, toMs]);
  const [rawBattlegrounds] = await db.query<RowDataPacket[]>(AUTHORITY_COVERAGE_SQL,
    [toMs, toMs, toMs, toMs, "authority.pvp", toMs, config.cohort, "queue_warsong", fromMs, toMs]);
  const [rawAuctions] = await db.query<RowDataPacket[]>(AUTHORITY_COVERAGE_SQL,
    [toMs, toMs, toMs, toMs, "authority.auction", toMs, config.cohort, "list_auction", fromMs, toMs]);
  const sameBoot = (...boots: unknown[]) => !boots.some(b => typeof b === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(b) && b !== window.bootId);
  const battlegrounds = rawBattlegrounds.filter(row => {
    try { return sameBoot(decode(row.native_entry)?.boot_id, decode(row.native_terminal)?.boot_id); } catch { return true; }
  });
  const auctions = rawAuctions.filter(row => {
    try {
      const res = decode(row.result_json ?? {});
      return sameBoot(res?.auction_native_listing?.boot_id, decode(row.native_collection)?.boot_id);
    } catch { return true; }
  });
  const ids=auctions.slice(0,LIMIT).flatMap(row=>{
    try{const parsed=AuctionCollectionWitnessSchema.safeParse(decode(row.native_collection));
      return parsed.success&&parsed.data.collection_decision_id?[parsed.data.collection_decision_id]:[];
    }catch{return [];}
  });
  const choices=ids.length?(await db.query<RowDataPacket[]>(`SELECT c.*,UNIX_TIMESTAMP(c.created_at)*1000 created_ms,
    UNIX_TIMESTAMP(c.deadline)*1000 deadline_ms,
    EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.auction_collection'
      AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='auction.collection_settled' AND e.observed_at_ms<=?
      AND JSON_EXTRACT(e.payload_json,'$.native_collection')=JSON_EXTRACT(c.result_json,'$.native_collection')) terminal_projected,
    EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
      AND r.soul_id=c.soul_id AND r.state='committed' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND r.model='gpt-5.6-luna' AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=? WHERE e.source_kind='system'
      AND e.source_identity='authority.auction_collection' AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id
      AND e.audience='self' AND e.authority='observed' AND e.event_kind='auction.collection_settled'
      AND JSON_EXTRACT(e.payload_json,'$.native_collection')=JSON_EXTRACT(c.result_json,'$.native_collection')) reassessed
    FROM soul_authority_decision c WHERE c.decision_id IN (?) AND c.soul_id IN (?) LIMIT 1000`,
    [toMs,toMs,ids,config.cohort]))[0]:[];
  const choiceById=new Map(choices.map(c=>[c.decision_id,c]));
  const [rawPurchases]=await db.query<RowDataPacket[]>(`SELECT c.*,UNIX_TIMESTAMP(c.created_at)*1000 created_ms,
    UNIX_TIMESTAMP(c.deadline)*1000 deadline_ms,
    EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.auction_purchase'
      AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='auction.buyer_paid_mail_delivered' AND e.observed_at_ms<=?
      AND JSON_EXTRACT(e.payload_json,'$.native_payment_and_mail_verified')=TRUE
      AND JSON_EXTRACT(e.payload_json,'$.native_purchase')=JSON_EXTRACT(c.result_json,'$.native_purchase')) terminal_projected,
    EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
      AND r.soul_id=c.soul_id AND r.state='committed' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND r.model='gpt-5.6-luna' AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=? WHERE e.source_kind='system'
      AND e.source_identity='authority.auction_purchase' AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id
      AND e.audience='self' AND e.authority='observed' AND e.event_kind='auction.buyer_paid_mail_delivered'
      AND JSON_EXTRACT(e.payload_json,'$.native_payment_and_mail_verified')=TRUE
      AND JSON_EXTRACT(e.payload_json,'$.native_purchase')=JSON_EXTRACT(c.result_json,'$.native_purchase')) reassessed
    FROM soul_authority_decision c WHERE c.soul_id IN (?)
      AND JSON_UNQUOTE(JSON_EXTRACT(c.result_json,'$.action'))='buy_auction'
      AND c.created_at>=FROM_UNIXTIME(?/1000) AND c.created_at<=FROM_UNIXTIME(?/1000)
    ORDER BY c.created_at,c.decision_id LIMIT 1001`,[toMs,toMs,config.cohort,fromMs,toMs]);
  const [rawPickups]=await db.query<RowDataPacket[]>(`SELECT c.*,UNIX_TIMESTAMP(c.created_at)*1000 created_ms,
    UNIX_TIMESTAMP(c.deadline)*1000 deadline_ms,
    EXISTS(SELECT 1 FROM soul_life_event e WHERE e.source_kind='system' AND e.source_identity='authority.auction_pickup'
      AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id AND e.audience='self' AND e.authority='observed'
      AND e.event_kind='auction.buyer_usable_inventory' AND e.observed_at_ms<=?
      AND JSON_EXTRACT(e.payload_json,'$.usable_inventory_verified')=TRUE
      AND JSON_EXTRACT(e.payload_json,'$.native_pickup')=JSON_EXTRACT(c.result_json,'$.native_pickup')) terminal_projected,
    EXISTS(SELECT 1 FROM soul_life_event e JOIN soul_life_decision r ON r.trigger_event_id=e.event_id
      AND r.soul_id=c.soul_id AND r.state='committed' AND UNIX_TIMESTAMP(r.committed_at)*1000>=e.observed_at_ms
      AND r.model='gpt-5.6-luna' AND JSON_CONTAINS(JSON_EXTRACT(r.result_json,'$.evidence'),JSON_QUOTE(e.event_id))
      AND UNIX_TIMESTAMP(r.committed_at)*1000<=? WHERE e.source_kind='system'
      AND e.source_identity='authority.auction_pickup' AND e.source_boot_id=c.decision_id AND e.actor_soul_id=c.soul_id
      AND e.audience='self' AND e.authority='observed' AND e.event_kind='auction.buyer_usable_inventory'
      AND JSON_EXTRACT(e.payload_json,'$.usable_inventory_verified')=TRUE
      AND JSON_EXTRACT(e.payload_json,'$.native_pickup')=JSON_EXTRACT(c.result_json,'$.native_pickup')) reassessed
    FROM soul_authority_decision c WHERE c.soul_id IN (?)
      AND JSON_UNQUOTE(JSON_EXTRACT(c.result_json,'$.action'))='take_auction_item'
      AND c.created_at>=FROM_UNIXTIME(?/1000) AND c.created_at<=FROM_UNIXTIME(?/1000)
    ORDER BY c.created_at,c.decision_id LIMIT 1001`,[toMs,toMs,config.cohort,fromMs,toMs]);
  const purchases = rawPurchases.filter(row => {
    try { return sameBoot(decode(row.result_json)?.native_purchase?.boot_id); } catch { return true; }
  });
  const pickups = rawPickups.filter(row => {
    try { return sameBoot(decode(row.result_json)?.native_pickup?.boot_id); } catch { return true; }
  });
  const attackEvidence=await inspectCoordinationAttacks(db,window);
  const {links:_,...attackSummary}=attackEvidence;
  const chat_to_action=await inspectChatDeliveries(db,window,attackSummary);
  const nativeTime=await inspectNativeTime(db,window);
  const quest=await inspectQuestLifecycles(db,window);
  const gathering=await inspectGatheringLifecycles(db,window);
  const restart_model_failure_recovery=await inspectRecoveryLifecycle(db,window);
  const dungeon=await inspectDungeonLifecycles(db,window);
  return {...summarizeGameplayCoverage({ window, duels, battlegrounds,purchases,pickups,attackEvidence,
    queried:{battlegrounds:rawBattlegrounds.length,auctions:rawAuctions.length,purchases:rawPurchases.length,pickups:rawPickups.length},
    auctions: auctions.map(row => {
      let choice;try{choice=choiceById.get(decode(row.native_collection)?.collection_decision_id);}catch{}
      return {...row,phase:row.auction_phase,collection_choice:choice};
    }) }),chat_to_action,productive_action_hours:nativeTime,quest,gathering,restart_model_failure_recovery,dungeon};
}
