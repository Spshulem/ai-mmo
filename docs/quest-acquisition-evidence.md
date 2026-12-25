# Native quest acquisition diagnostics

An acquisition lease can be admitted without the quest ever being accepted.
To diagnose this boundary, the native ledger records bounded stage counters:
admitted, action entered, no giver found, approach requested, interaction ready,
acceptance handler called, acceptance rejected, and native quest status held.

These are diagnostics, not permission or lifecycle certificates. Recording
requires the exact existing acquisition lease, quest, group and owner before its
original expiry. Reads never admit, renew, revoke or replay execution. Once the
native status becomes held, the trace freezes. Retired leases preserve their
trace while mismatched requests reveal nothing.

The native Lua read adds an optional fourth return. Failure outbox events copy
only bounded fields and freeze them across retries. The sidecar exposes a trace
only through the existing exact actor/boot/lease/activity terminal correlation.
Legacy three-return readers and old events remain valid with no diagnostic.

The trace distinguishes a missing execution turn from giver discovery, approach
or acceptance failure. An approach request is not movement; an interaction
check is not acceptance; acceptance is not objective completion or reward.
Native events, retained progression and committed reassessment remain required
for the full quest lifecycle.
