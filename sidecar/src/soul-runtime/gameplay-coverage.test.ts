import "../test-env.ts";
import { expect, test } from "bun:test";
import { AUTHORITY_COVERAGE_SQL, DUEL_COVERAGE_SQL, inspectGameplayCoverage, summarizeGameplayCoverage } from "./gameplay-coverage.ts";

function fixture() {
  const boot = crypto.randomUUID(), pairId = crypto.randomUUID(), leases = [crypto.randomUUID(), crypto.randomUUID()];
  const window = { fromMs: 0, toMs: 1_000_000, bootId: boot, cohort: Array.from({ length: 100 }, (_, i) => i + 1) };
  const bindings = leases.map((leaseId, i) => ({ pairId, bootId: boot, leaseId, peerLeaseId: leases[1-i],
    soulId: i+1, peerSoulId: 2-i, activityId: crypto.randomUUID(), activityVersion: 1, characterGuid: 101+i,
    peerCharacterGuid: 102-i, actorGeneration: 7+i, peerActorGeneration: 8-i, nativeGeneration: 17+i,
    peerNativeGeneration: 18-i, mapId: 0, actorPhaseMask: 1, peerPhaseMask: 1,
    issuedAtMs: 1000, dispatchAuthorizedAtMs: 1100, expiresAtMs: 121000 }));
  const receipts = bindings.map(b => ({ pair_id: pairId, boot_id: boot, lease_id: b.leaseId, peer_lease_id: b.peerLeaseId,
    character_guid: b.characterGuid, peer_character_guid: b.peerCharacterGuid, native_generation: b.nativeGeneration,
    peer_native_generation: b.peerNativeGeneration, map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1,
    expires_at_ms: 121000, admitted_at_ms: 1200, requested_at_ms: 1300, started_at_ms: 4500, ended_at_ms: 20000,
    phase: "completed", reason: "native_duel_damage_win", end_type: 1, winner_character_guid: 101, arbiter_guid: "1234",
    native_damage_finish: true, evidence_source: "native_duel_lifecycle" }));
  const duels = bindings.map((b, i) => {
    const triggerId = crypto.randomUUID(), decisionId = crypto.randomUUID();
    const scope = { objective: "Practice", target_ids: [b.peerCharacterGuid], participant_soul_ids: [b.peerSoulId],
      item_id: null, quantity: null, max_price_copper: null, constraints: [] };
    return { lease_id: b.leaseId, boot_id: boot, soul_id: b.soulId, character_guid: b.characterGuid,
      target_id: b.peerCharacterGuid, actor_generation: b.actorGeneration, activity_id: b.activityId,
      activity_version: 1, issued_ms: 1000, expiry_ms: 121000, consent_model: "gpt-5.6-luna",
      decision_id: decisionId, parent_id: decisionId, plan_scope: scope,
      consent_json: { decision_id: decisionId, disposition: "commit", motivation: { change: "retain", evidence: [triggerId] },
        relationships: [], activity: { activity_id: b.activityId, adapter: "duel", purpose: "Practice",
          scope, review_after_ms: 30_000, expires_after_ms: 120_000 }, speech: null,
        attention: { routine_event_kinds: [], review_after_ms: 30_000 }, rationale: "Practice", evidence: [triggerId] },
      trigger_id: triggerId, trigger_ms: 500, trigger_boot: boot, trigger_generation: b.actorGeneration,
      trigger_actor: b.soulId, trigger_source: "worldserver.quest", trigger_kind: "native", trigger_authority: "observed",
      trigger_payload: { duel_observations: [{ boot_id: boot, soul_id: b.soulId, character_guid: b.characterGuid,
        actor_generation: b.actorGeneration, native_generation: b.nativeGeneration, peer_soul_id: b.peerSoulId,
        peer_character_guid: b.peerCharacterGuid, peer_actor_generation: b.peerActorGeneration,
        peer_native_generation: b.peerNativeGeneration, map_id: 0, actor_phase_mask: 1, peer_phase_mask: 1,
        distance_yards: 8, observed_at_ms: 500, outdoor_solo_bot_pair: true, execution_available: true,
        evidence_source: "native_duel_peer" }] },
      consent_ms: 800, state: "completed", dispatch_ms: 1100, dispatch_detail: { pair_id: pairId },
      pair_detail: { pair_json: JSON.stringify({ pair_id: pairId, bindings }) }, reassessed_ms: 21000,
      event_json: { event_id: crypto.randomUUID(), soul_id: b.soulId, source: { kind: "native", identity: "worldserver.quest", boot_id: boot },
        dedupe_key: crypto.randomUUID(), kind: "duel.completed", actor_soul_id: b.soulId, actor_generation: b.actorGeneration,
        occurred_at_ms: 20000, observed_at_ms: 20000, authority: "observed", audience: "self", payload_version: 1,
        payload: { execution_lease_id: b.leaseId, activity_id: b.activityId, activity_version: 1,
          duel_receipt: receipts[i], peer_duel_receipt: receipts[1-i] } } };
  });
  return { window, duels, battlegrounds: [] as any[], auctions: [] as any[] };
}
test("duel coverage requires both exact native lifecycles and both reassessments", () => {
  const f = fixture(), result = summarizeGameplayCoverage(f);
  expect(result.duel.reciprocal_native_completions).toBe(1); expect(result.duel.both_reassessed).toBe(1);
  expect(result.exact_head_gameplay_certified).toBe(false);
  f.duels[1]!.reassessed_ms = 0;
  expect(summarizeGameplayCoverage(f).duel.both_reassessed).toBe(0);
  f.duels.pop(); expect(summarizeGameplayCoverage(f).duel.reciprocal_native_completions).toBe(0);
});
test("unbound, expired, stale, non-Luna or inconsistent duel evidence cannot pass", () => {
  for (const mutate of [
    (f: any) => f.duels[1].boot_id = "other", (f: any) => f.duels[1].state = "expired",
    (f: any) => f.duels[1].consent_model = "gpt-6-luna:decisions",
    (f: any) => f.duels[1].consent_ms = undefined, (f: any) => f.duels[1].target_id = 999,
    (f: any) => f.duels[1].trigger_actor = 999, (f: any) => f.duels[1].event_json.actor_generation = 99,
    (f: any) => f.duels[1].dispatch_ms = 121000,
    (f: any) => f.duels[1].trigger_payload.duel_observations[0].native_generation = 999,
    (f: any) => f.duels[1].event_json.payload.duel_receipt.native_damage_finish = false,
    (f: any) => f.duels.push(f.duels[1]),
  ]) { const f = fixture(); mutate(f); expect(summarizeGameplayCoverage(f).duel.reciprocal_native_completions).toBe(0); }
});
test("BG queue attempts, entry and result projection remain distinct from callout/action completion", () => {
  const f = fixture(); f.battlegrounds = [{ choice: "accept", action: "queue_warsong", dispatch: "issued" }];
  expect(summarizeGameplayCoverage(f).battleground.entered).toBe(0);
  Object.assign(f.battlegrounds[0], { instance_id: 23, entered: 1, phase: "completed", completed: 1, persisted_result: 1, reassessed: 1 });
  const bg = summarizeGameplayCoverage(f).battleground;
  expect(bg.persisted_result_projected).toBe(1); expect(bg.reassessed).toBe(1); expect(bg.status).toBe("coverage_gap");
  expect(bg.missing_witnesses).toContain("grounded_callout_to_action");
  f.battlegrounds[0].dispatch = "rejected"; expect(summarizeGameplayCoverage(f).battleground.native_end_observed).toBe(0);
});
test("earned listing and sale mail are measured but never become wallet collection or buyer intent", () => {
  const f = fixture(); f.auctions = [{ choice: "accept", action: "list_auction", dispatch: "issued", listed: 1 }];
  expect(summarizeGameplayCoverage(f).auction_settlement.earned_listing).toBe(0);
  Object.assign(f.auctions[0], { intent_hash: "bound", phase: "sale_mail_verified", sale_mail: 1, reassessed: 1 });
  const ah = summarizeGameplayCoverage(f).auction_settlement;
  expect(ah.earned_listing).toBe(1); expect(ah.buyer_delivery_and_available_seller_mail).toBe(1);
  expect(ah.status).toBe("coverage_gap"); expect(ah.missing_witnesses).toContain("seller_wallet_collection_and_net_fee_receipt");
});
test("persisted native wallet collection closes only its own gate and needs its own reassessment",()=>{
  const f=fixture();
  const w={format:"native-auction-collection-v1",evidence_source:"native_mail_take_money",boot_id:f.window.bootId,
    character_guid:101,actor_generation:3,native_generation:7,observed_at_ms:20000,mail_id:41,auction_id:30,
    item_id:2589,quantity:2,buyer_character_guid:102,sale_copper:80,buyout_copper:80,deposit_returned_copper:10,
    fee_copper:4,collected_copper:86,wallet_before_copper:1000,wallet_after_copper:1086,durability_verified:false};
  const row={choice:"accept",action:"list_auction",dispatch:"issued",soul_id:1,character_guid:101,
    intent_hash:"bound",listed:1,phase:"seller_wallet_collected",collection_event:1,collection_witness_projected:1,
    collection_reassessed:1,native_collection:w};
  f.auctions=[row];
  const result=summarizeGameplayCoverage(f).auction_settlement;
  expect(result.native_seller_wallet_collections).toBe(1);expect(result.collection_reassessed).toBe(1);
  expect(result.missing_witnesses).not.toContain("seller_wallet_collection_and_net_fee_receipt");
  expect(result.missing_witnesses).toContain("buyer_need_and_funded_purchase");
  expect(result.missing_witnesses).toContain("independent_collection_choice");
  for(const change of [{boot_id:crypto.randomUUID()},{character_guid:102},{observed_at_ms:1_000_001}]){
    row.native_collection={...w,...change};
    expect(summarizeGameplayCoverage(f).auction_settlement.native_seller_wallet_collections).toBe(0);
  }
  row.native_collection=w;row.collection_witness_projected=0;
  expect(summarizeGameplayCoverage(f).auction_settlement.native_seller_wallet_collections).toBe(0);
});
test("BG native score chain covers body/boot and contribution, never substitutes for callout evidence",()=>{
  const f=fixture();
  const entry={format:'native-warsong-score-v1',boot_id:f.window.bootId,actor_generation:3,native_generation:7,
    character_guid:101,instance_id:17,map_id:489,observed_at_ms:4000,match_elapsed_ms:3000,phase:'entered',
    match_in_progress:true,winner_pvp_team_id:null,damage_done:10,healing_done:0,killing_blows:0,
    evidence_source:'native_battleground_scoreboard'};
  const row={choice:'accept',action:'queue_warsong',dispatch:'issued',soul_id:1,character_guid:101,
    created_ms:1000,request_snapshot:'7:101:0:15:0:0:1:0:0',instance_id:17,entered:1,completed:1,phase:'completed',
    native_entry:entry,native_terminal:{...entry,observed_at_ms:20000,match_elapsed_ms:19000,phase:'completed',
      match_in_progress:false,winner_pvp_team_id:1,damage_done:100}};
  f.battlegrounds=[row];
  const result=summarizeGameplayCoverage(f);
  expect(result.battleground.boot_body_bound_score_results).toBe(1);
  expect(result.battleground.combat_participants).toBe(1);
  expect(result.battleground.missing_witnesses).toEqual(['grounded_callout_to_action']);
  expect(result.exact_head_gameplay_certified).toBe(false);
  row.native_terminal.boot_id=crypto.randomUUID();
  expect(summarizeGameplayCoverage(f).battleground.rejected_score_witnesses).toBe(1);
  expect(summarizeGameplayCoverage(f).battleground.combat_participants).toBe(0);
});
test("action-hours has a named denominator and excludes uptime, lease length and duel idle time", () => {
  const f = fixture(); f.window.toMs = 86_400_000;
  const hours = summarizeGameplayCoverage(f).productive_action_hours;
  expect(hours.fixed_cohort_wall_clock_capacity_hours).toBe(2400);
  expect(hours.observed_duel_elapsed_soul_hours).toBe(31_000 / 3_600_000);
  expect(hours.productive_hours).toBeNull(); expect(hours.lease_time_or_uptime_counted_as_productive).toBe(false);
});
test("bounded queries include system authority events and mark truncation and invalid cohorts", async () => {
  expect(AUTHORITY_COVERAGE_SQL).toContain("e.source_kind='system'");
  expect(AUTHORITY_COVERAGE_SQL).toContain("e.source_boot_id=d.decision_id");
  expect(AUTHORITY_COVERAGE_SQL).toContain("r.soul_id=d.soul_id");
  expect(DUEL_COVERAGE_SQL).toContain("e.event_id=l.terminal_event_id");
  const f = fixture(); f.auctions = Array(1001).fill({});
  expect(summarizeGameplayCoverage(f).truncated.auction).toBe(true);
  // Boot filtering may shorten the rows; the SQL row count still decides.
  const g = fixture(), queried = { battlegrounds: 1, auctions: 1, purchases: 1, pickups: 1 };
  expect(Object.values(summarizeGameplayCoverage({ ...g, queried }).truncated)).toEqual([false, false, false, false, false]);
  for (const [key, flag] of [["battlegrounds", "battleground"], ["auctions", "auction"],
    ["purchases", "auction_purchase"], ["pickups", "auction_pickup"]] as const)
    expect(summarizeGameplayCoverage({ ...g, queried: { ...queried, [key]: 1001 } }).truncated).toMatchObject({ [flag]: true });
  f.window.cohort.pop(); expect(() => summarizeGameplayCoverage(f)).toThrow();
  await expect(inspectGameplayCoverage({ query: async () => { throw new Error("must not query"); } } as any,
    { mode: "hybrid", samplePercent: 1, minimumConfidence: .9, cohort: Array.from({ length: 100 }, (_, i) => i+1) })).rejects.toThrow("fixed100_zero_outside_required");
});
test("prior-boot rows cannot hide a truncated gameplay read", async () => {
  const boot = crypto.randomUUID(), old = crypto.randomUUID();
  const stale = (action: string) => ({ native_entry: { boot_id: old }, native_collection: action === "list_auction" ? { boot_id: old } : null,
    result_json: { native_purchase: { boot_id: old }, native_pickup: { boot_id: old } } });
  const db = { query: async (sql: string, args: unknown[] = []) => {
    if (sql.includes("FROM soul_native_runtime")) return [[{ boot_id: boot, started_ms: 1, now_ms: 100_000_000 }]];
    if (sql === AUTHORITY_COVERAGE_SQL) return [Array(1001).fill(stale(String(args[7])))];
    if (sql.includes("'buy_auction'") || sql.includes("'take_auction_item'")) return [Array(1001).fill(stale(""))];
    return [[]];
  } } as any;
  const report = await inspectGameplayCoverage(db, { mode: "hybrid", samplePercent: 0, minimumConfidence: .9,
    cohort: Array.from({ length: 100 }, (_, i) => i + 1) } as any);
  expect(report.truncated).toEqual({ duel: false, battleground: true, auction: true, auction_purchase: true, auction_pickup: true });
  expect(report.battleground.status).toBe("coverage_gap");
  expect(report.auction_settlement.status).toBe("coverage_gap");
});
