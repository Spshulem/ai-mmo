# Meeting runtime activation gate

## Current result

The native meeting-permit candidate compiled, linked, resolved its runtime
dependencies and passed the executable version probe. It did **not** pass live
activation: the world process restarted repeatedly with exit code 139 during
population login. Container inspection reported no OOM kill. The root cause is
not established; neither the observer nor the permit implementation has been
isolated as the cause.

The previous runtime was restored. A subsequent inspection found it running
without restarts. The 16 existing reservations, owed crafted output and historical
execution markers were unchanged. This is recovery evidence, not a long soak.

Dynamic movement remains disabled. No successful meeting, item handoff, auction
sale or group completion follows from the candidate build or startup probes.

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
