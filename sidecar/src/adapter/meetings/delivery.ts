// 38_dynamic_delivery.lua on protocol v2: convert one verified discovered arrival into one server-scoped native trade.
// The server derives the immutable terms; this module only reports fresh local holdings, prepares the exact stack once
// when needed (the material-trade family's `stack_prepare` lease under the meeting permits) and hands the authorized
// trade to the F15 coordinator with the meeting handoff.

import { materialTrade, prepareStack } from "../material-trade.ts";
import type { AdapterContext } from "../runtime.ts";
import { env, int, lowerId, markers, post, read, record, sessions, type Json } from "./common.ts";

interface DeliveryState {
  active: number;
  started: number;
  completed: number;
  failed: number;
  attempted: Set<string>;
  preparationAttempted: Set<string>;
}

function deliveryState(ctx: AdapterContext): DeliveryState {
  return ctx.state<DeliveryState>("meetings-delivery", () => ({ active: 0, started: 0, completed: 0, failed: 0, attempted: new Set(),
    preparationAttempted: new Set() }));
}

export function dynamicDeliveryStatus(ctx: AdapterContext) {
  const D = deliveryState(ctx);
  return { active: D.active, started: D.started, completed: D.completed, failed: D.failed };
}

type Position = { bag: number; slot: number; guid: number; count: number };
const position = (v: unknown): v is Position => record(v) && int(v.bag, 0, 255) && int(v.slot, 0, 255) && int(v.guid, 1, 4294967295) &&
  int(v.count, 1, 100000);

/**
 * D.start(first, second, expected, event, callback). false = not started (some rejections report a reason through
 * `callback` first, as 3.3.5 did); else `callback` gets exactly one outcome: trade_reconciled, a material trade
 * outcome, delivery_scope_unconfirmed or trade_preflight_rejected.
 */
export async function startDynamicDelivery(ctx: AdapterContext, first: number, second: number, expected: unknown, event: unknown,
  callback: (outcome: string) => void): Promise<boolean> {
  const D = deliveryState(ctx);
  const boot = sessions.boot(ctx);
  const e = expected as Json;
  if (!env.dynamic() || !boot || typeof callback !== "function" || D.active >= 20 || D.started >= 1000 || !record(e) ||
    !record(e.scope) || !lowerId(e.operation_id) || !lowerId(event) || D.attempted.has(e.operation_id)) return false;
  const s = e.scope;
  if (e.operation_id !== s.commitment_id || s.boot_id !== boot || !record(s.terms)) return false;
  const supplier = first === s.supplier.character_guid ? first : second;
  const recipient = supplier === first ? second : first;
  if (supplier !== s.supplier.character_guid || recipient !== s.recipient.character_guid) return false;
  const itemId = s.terms.item_id, count = s.terms.count;
  if (!int(itemId, 1, 4294967295) || !int(count, 1, 100000)) return false;
  const stock = await read(ctx, supplier, "delivery_stock", { item_id: itemId, count });
  if (!stock) return false;
  let picked: Position | null = position(stock.exact) ? stock.exact : null;
  if (!picked) {
    const source = position(stock.larger) ? stock.larger : null;
    if (!source || D.preparationAttempted.has(e.operation_id)) {
      callback("exact_stack_unavailable");
      return false;
    }
    D.preparationAttempted.add(e.operation_id);
    if (!markers.claim(`ai-mmo-dynamic-stack-${e.operation_id}`)) {
      callback("stack_preparation_claim_unavailable");
      return false;
    }
    let value: Awaited<ReturnType<typeof prepareStack>> = null;
    try {
      value = await prepareStack(ctx, supplier, { bag: source.bag, slot: source.slot, guid: source.guid }, itemId, count, 0, e.operation_id,
        { recipient, meeting_spawn_id: s.terms.meeting.spawn_id });
    } catch {
      value = null;
    }
    if (!value) {
      callback("stack_preparation_unconfirmed");
      return false;
    }
    const scan = await read(ctx, supplier, "stack_candidates", { item_id: itemId });
    const observed = Array.isArray(scan?.stacks) ? (scan!.stacks as Json[]).find((x) => x.bag === value!.bag && x.slot === value!.slot) : undefined;
    if (!observed || scan!.item_id !== itemId || observed.guid !== value.guid || observed.count !== count || value.count !== count ||
      value.guid === source.guid) {
      callback("stack_preparation_unconfirmed");
      return false;
    }
    picked = { bag: value.bag, slot: value.slot, guid: value.guid, count };
  }
  const supplierStock = await read(ctx, supplier, "delivery_stock", { item_id: itemId, count });
  const recipientStock = await read(ctx, recipient, "delivery_stock", { item_id: itemId, count });
  const supplierCount = supplierStock?.item_count, recipientCount = recipientStock?.item_count;
  const supplierMoney = supplierStock?.money, recipientMoney = recipientStock?.money;
  if (!int(supplierCount, count, 100000) || !int(recipientCount, 0, 100000 - count) || !int(supplierMoney, 0, 2147483647) ||
    !int(recipientMoney, 0, 2147483647)) return false;
  if (D.attempted.has(e.operation_id)) return false;
  D.attempted.add(e.operation_id);
  D.active += 1;
  D.started += 1;
  let done = false;
  const finish = (outcome: string) => {
    if (done) return;
    done = true;
    D.active -= 1;
    if (outcome === "trade_reconciled") D.completed += 1;
    else D.failed += 1;
    callback(outcome);
  };
  const bag = picked.bag, slot = picked.slot, guid = picked.guid;
  ctx.queued().background("dynamic-delivery", async (bg) => {
    try {
      const res = await post("/native/meeting-delivery/prepare", { meeting_operation_id: e.operation_id, meeting_event_id: event,
        stack_guid: guid, stack_count: count, supplier_item_count: supplierCount, recipient_item_count: recipientCount,
        supplier_money: supplierMoney, recipient_money: recipientMoney });
      const r = res.json;
      if (res.status !== 200 || !r || r.command_authorized !== false || r.native_offer_required !== true || r.state !== "current" ||
        !lowerId(r.trade_commitment_id) || r.meeting_commitment_id !== e.operation_id || r.meeting_operation_id !== e.operation_id ||
        r.meeting_event_id !== event || !record(r.terms) || r.terms.item_id !== itemId || r.terms.count !== count || r.terms.stack_guid !== guid ||
        r.terms.craft_operation_id !== s.terms.craft_operation_id || r.terms.demand_id !== s.terms.demand_id ||
        r.terms.supplier_soul_id !== s.supplier.soul_id || r.terms.recipient_soul_id !== s.recipient.soul_id) {
        return finish("delivery_scope_unconfirmed");
      }
      const started = await materialTrade(bg, supplier, recipient, bag, slot, r.terms, finish, { meeting_operation_id: e.operation_id,
        meeting_event_id: event, meeting_spawn_id: s.terms.meeting.spawn_id, expires_ms: r.expires_ms, trade_commitment_id: r.trade_commitment_id });
      if (!started) finish("trade_preflight_rejected");
    } catch (err) {
      console.error("[adapter] dynamic_delivery failed:", err);
      finish("trade_preflight_rejected");
    }
  });
  return true;
}
