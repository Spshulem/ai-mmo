# Population-aware stalled-goal recovery

Replaces the fixed six-per-hour global limit with FIFO admission. The hourly
maximum is `min(120, max(6, ceil(tracked_leveling_goals / 8)))`, with at least
30 seconds between dispatches and at most two unexpired pending replans. These
are upper bounds; native actor sampling, protections, backoff and the shared
sidecar model-budget ledger may reduce actual throughput. No extra budget exists.

Eligible actors keep queue order across repeated samples. Native progress,
replacement goals, logout and protected combat/group/PvP/death/attention remove
obsolete queued work. Entries not refreshed for 180 seconds expire. Queue storage
is bounded to 1200 and never holds native object handles. Admission emits queue
depth, oldest eligible wait, hourly capacity and pending count for auditing.

Coverage: scale to 1000, FIFO fairness across timer order, two outstanding calls,
stale head and callback timeout, protected actors, logout, real progress, changed
goals and the hourly cap. Small populations retain a minimum six-call ceiling.
Native late-response validation and per-bot exponential backoff remain in place.

This changes admission for existing measurable leveling goals. It does not yet
implement profession/raid objectives or certify that replanning recovers every
stall. Live effectiveness must compare eligible queue wait and subsequent native
progress, not count model requests as successful recovery.
