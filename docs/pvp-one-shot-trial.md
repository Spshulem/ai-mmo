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

Before activation record eligible factions/roles, zero existing trial instances,
and native queue state privately. Afterwards verify admission, instance entry,
balanced participation, objectives, completion and recovery separately. A marker
is only an admission-attempt receipt, never proof of a match or its completion.
Do not enable this concurrently with unrelated native auto-queue experiments.
