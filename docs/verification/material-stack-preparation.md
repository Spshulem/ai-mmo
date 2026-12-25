# Preparing exact trade quantities

Supply plans express needed units; existing inventory often stores larger stacks.
The capped material-trade trial prefers a suitable existing whole stack. If none
exists, it may prepare the exact deficit (or agreed delivery quantity) with the
native `Player::SplitItem` operation before publishing fresh demand and offers.

The adapter requires the configured supplier, item and trial, a ready bot body,
tradeable non-quest inventory, a quantity of 1–20, protected stock after transfer,
and an empty inventory slot. Bound, banked, equipped or in-trade sources reject.
Slot selection checks the core's storage plan and skips incompatible specialty
bags, occupied slots and plans that would redirect or merge the requested stack.
The core rechecks destination storage restrictions during the split. A rejected split is not
permission to invent stock or discard items to make room.

Preparation returns a newly observed stack only when the source reduction and
destination count match, total owned quantity is unchanged, and gold is unchanged.
Lua rereads the returned slot/GUID/count before constructing any offer. It attempts
preparation at most once per trial runtime, claims a separate durable preparation
marker before splitting, and never rearms an uncertain split after restart. A
suitable existing stack avoids another split. Missing native support or an
uncertain result stops the trial; the marker is not automatically cleared.

This moves only the supplier's own inventory. It is not recipient consent,
reservation, delivery, payment, item provenance or successful persistence evidence.
Normal bilateral consent, current demand, native trade and committed settlement
remain mandatory. An uncertain preparation may have changed stack layout; do not
replay it or manufacture compensation. The protected crafted obligation is not
released by this operation.

Lua regression tests cover preparation before consent, actual inventory recheck,
old runtime rejection and the subsequent normal trade flow. A full native build
and a live partial-stack transfer are still required for certification.
