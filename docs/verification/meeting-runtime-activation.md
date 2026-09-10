# Meeting runtime activation gate

## Current result

The native meeting-permit candidate compiled, linked, resolved its runtime
dependencies and passed the executable version probe. It did **not** pass live
activation: the world process restarted repeatedly with exit code 139 during
population login. Container inspection reported no OOM kill. The root cause
was subsequently narrowed using an isolated game-database snapshot and core dump.

The previous runtime was restored. A subsequent inspection found it running
without restarts. The 16 existing reservations, owed crafted output and historical
execution markers were unchanged. This is recovery evidence, not a long soak.

Dynamic movement remains disabled. No successful meeting, item handoff, auction
sale or group completion follows from the candidate build or startup probes.

## Isolated crash evidence

With Lua and meeting discovery disabled, the same native candidate crashed during
population login while `BGJoinAction::Execute` selected the Warsong queue. The
faulting `AiObjectContext::GetValue` received a null pointer. However, the core
contained a valid `PlayerbotAI::aiObjectContext` pointer at offset 856; the caller's
machine code loaded offset 816 (`0x330`). This demonstrates inconsistent object
layout across compiled code, not merely an absent AI context.

A complete clean rebuild was requested from the preserved source. Do not repair
this by adding a null check to battleground entry or by recompiling only that
caller: other cached translation units may contain the same stale layout.
The rebuilt executable still needs layout inspection and isolated population
startup before any new live activation. The precise cache invalidation failure
has not yet been established.

## Required before another activation

1. Preserve the failed binary and build provenance. Capture a native backtrace
   using a private diagnostic environment before attributing the crash.
2. Verify candidate/source/header consistency and exercise population login with
   discovery disabled, then separately test observation. Do not run two worlds
   against the live character database.
3. Require completed population startup and a bounded stability observation with
   no restarts; dependency resolution and `--version` alone are insufficient.
4. Verify the current native session, owed inventory, reservations and both file
   and directory execution markers before enabling any bounded movement trial.
5. Complete durable plan and independent choice validation, native consent,
   exactly-once dispatch, arrival and persisted item delivery. Expired or uncertain
   attempts must be reconciled, never replayed to make the trial pass.

The choice scheduler now accepts a valid expired deadline as a stopped worker on
restart. Regression coverage verifies no plan reads or model evaluations occur;
invalid or unbounded deadlines still fail validation.
