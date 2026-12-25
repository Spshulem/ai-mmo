# US5 — Player-driven economy

Priority: P2 · Requirements: FR-50, FR-51 · Evidence: E1, E4.

## Experience

A crafter needs materials, buys or gathers them, makes an item another player needs, advertises or lists it, and completes a real sale. Prices and repeat customers influence the next session's goals.

The September 7 [community extension](../community-outcomes.md) includes native
profession skill progression, requested enchanting, useful gear upgrades, gifts
and demand coverage. Persistent jobs use actual recipes, materials and funds;
custom NPC shops or farming buildings are not required. Empty AH and missing
recipient use are explicit failures to meet the intended experience.

## Included

- Fresh character snapshots: usable gold, inventory, bag space, professions, known recipes, material requirements, and existing listings.
- A small initial catalog of useful consumables/materials, chosen after capability verification; gather → craft → advertise/list → buy → deliver → reconcile.
- Budgeted preferences, stock targets, price bounds, economic opportunity selection, and bounded natural-language negotiation.
- Native trade/Auction House/mail delivery as supported, with per-action receipts, retry reconciliation, cancellations, fees, and audit of sources/sinks.
- Explicitly tagged AH-bot bootstrap liquidity with limits; report whether goods were player-produced or supplied by a configured system.

## Existing foundation and build boundary

Keep the opt-in property/commission economy separate. Its sidecar gold and inventory are not authoritative character resources, and unfinished commission delivery is not a usable player market. Native game transactions own all money and items. No direct sidecar edits to character inventory tables.

## Acceptance

1. Twenty native gather/craft/sell/deliver loops balance real inputs, outputs, fees, and gold between participants.
2. One hundred duplicate, concurrent-purchase, crash, cancellation, lost-response, full-bag, insufficient-gold, and stale-offer cases create zero duplicate goods or unexplained balance changes.
3. A sale is complete only after actual item/currency evidence. An ambiguous transaction is held for reconciliation rather than automatically refunded or replayed.
4. Supply exhaustion changes price/listing/goal behavior within configured bounds; it does not spawn replacement resources. Human trades remain consent-based.

## Dependencies and limits

Requires the durable action protocol and native transaction capability gate before any live money/item mutation. Start with gather/craft/direct sale, then Auction House lifecycle and delivery. Autonomous NPC shopkeepers, property ownership, taxation, and complex market manipulation are deferred.
