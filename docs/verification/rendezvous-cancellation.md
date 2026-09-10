# Meeting cancellation and partial sends

Meeting dispatch queues one command for each actor. If only one command arrives,
an absent target is not evidence that the second command cannot execute later.
Neither elapsed time nor missing targets may release participant reservations.

The native `CancelRendezvousPair` adapter records an operation/spawn tombstone on
both configured actors before interrupting owned travel. Both actors must be
online on the same map and match the private native scope. A different existing
operation is rejected. Repeated cancellation preserves the original timestamp.
The command-ingress and target-installation paths both reject the tombstone, so
previously queued commands cannot start after cancellation. No new items, gold,
travel attempt, trade or fulfilled obligation is created.

`ReadRendezvousPair` can report `cancelled` for a tombstoned actor whose target
never installed. Missing targets without a tombstone remain unavailable. Native
cancellation can stop only the meeting's active owned movement and restore only
its owned solo-quest pause. Newer activities win.

The watcher attempts cancellation once at the dispatch deadline, unless already
handed off or settling. The acknowledgement alone cannot release anything: it
must obtain and persist a fresh native paired terminal receipt, then pass the
existing commitment/session/version checks to fail the meeting. The produced
craft obligation remains undelivered. Missing APIs, changed actors, different
maps or uncertain responses retain reservations and report an unconfirmed state.

Tombstones live with the native actor, not across restarts. Boot/generation checks
and durable one-shot dispatch claims still forbid replay across actor lifetimes;
old-boot reservations are not automatically released. Cross-map/offline recovery
and autonomous multi-operation scheduling remain separate unfinished work.

Verification requires parser/tombstone tests, watcher timeout/receipt tests,
authenticated result validation, a full pinned native build, and a live capped
partial-send trial that proves a delayed command cannot execute. Passing focused
tests does not certify native deployment or live recovery.
