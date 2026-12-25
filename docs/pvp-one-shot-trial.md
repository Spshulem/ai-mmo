# One-shot PvP admission trial

The native patch adds an opt-in guard, not a completed-match counter. In trial
mode it permits only Warsong bracket 4 (levels 50–59), with concurrent target 1,
and suppresses automatic rated-arena admission. Other native/human queue paths
are unchanged. It does not guarantee team balance or prevent every possible
native over-queue condition; instance counts and actual completion need evidence.

Keep disabled until the native build, eligible cohort and empty queue state are
verified. Trial configuration requires `AiMmo.PvpTrialEnabled = 1`, an absolute
`AiMmo.PvpTrialMarker` path under the private persistent logs volume, and native
`AiPlayerbot.RandomBotAutoJoinBG = 1`. Set WS brackets to `4`, WS count to `1`,
all other BG counts and rated-arena counts to `0`. Do not run the general runtime
setup script over tuned live configuration or reset characters to qualify.

The marker's parent must already exist and be writable by worldserver. Creating
the marker directory atomically consumes the sole admission attempt before the
queue flag is set. Empty paths, existing files/directories and filesystem errors
fail closed. Restarting does not rearm it; a failed queue still consumes it.
Never automatically remove the marker. Host power-loss durability is not proven.

The claimed process retains a ten-minute recruitment window outside the native
queue snapshot (which is reconstructed every check). Repeated checks can keep
the same trial open without claiming again. Observing a Warsong 50–59 instance,
reaching the deadline, changing marker paths, or a backward clock value closes
it permanently for that process. Timing uses the monotonic clock. The first
claim waits for the configured bot population; after claiming, instance closure
is still checked if bots disconnect. Restarting always fails closed against the
existing marker; installing this fix does not revive a consumed trial.

The deadline closes this automatic recruitment path only: it does not eject
already queued players or suppress other native/human queue paths. Proving a
match and its completion still requires native evidence. A new trial after the
previous marker was consumed needs explicit operator approval, not marker deletion.

Use `scripts/prepare-pvp-retrial.py --config <worldserver.conf>
--playerbot-config <playerbots.conf> --logs <persistent-logs> --trial <new-id>`
to validate a proposed retrial without changing configuration. The tool now
requires both join switches, only Warsong bracket 4, one Warsong instance, and
zero other battleground/rated-arena targets. Missing or duplicate settings fail
closed. Existing evidence, including dangling symlinks, cannot be reused.
`--apply` changes only the marker setting, after the operator has separately
checked the live population, faction eligibility, zero queues/instances, backup
and stopped realm. It does not restart, enable ongoing recruitment, or certify
a match. Never invoke it automatically in response to an empty match counter.

Before activation record eligible factions/roles, zero existing trial instances,
and native queue state privately. Afterwards verify admission, instance entry,
balanced participation, objectives, completion and recovery separately. A marker
is only an admission-attempt receipt, never proof of a match or its completion.
Do not enable this concurrently with unrelated native auto-queue experiments.
