# AIRTSHud Protocol v1

## Transport and envelope

- Addon prefix: `AIMMO_RTS`.
- Payloads are compact serialized messages within WoW 3.3.5a addon-message limits; large snapshots are chunked with checksum and expiry.
- Every message includes protocol version, match ID, epoch, sequence, message type, and payload.
- The client acknowledges the highest contiguous sequence. Duplicate and stale messages are harmless.
- Protocol mismatch produces an explicit upgrade message and leaves chat commands usable.

## Server messages

- `WELCOME`: protocol, capabilities, arena, team, commander, and snapshot version.
- `SNAPSHOT_BEGIN/PART/END`: authoritative full state and checksum.
- `DELTA`: ordered resource, entity, queue, objective, and timer changes.
- `COMMAND_ACK`: accepted/rejected command with display-safe reason.
- `ALERT`: attack, completion, disconnect, timeout, and recovery notices.
- `MATCH_END`: immutable result, reason, duration, and return-state acknowledgement.

## Client messages

- `HELLO`: addon/protocol version and supported capabilities.
- `RESYNC`: last good sequence/version.
- `COMMAND`: client command UUID, expected state version, and one bounded intent.
- `ACK`: highest contiguous server sequence.

The server derives actor identity from the authenticated game session, never from an addon-supplied player GUID.

## HUD acceptance

- Resource bar, match timer, objective state, selected-unit panel, command palette, build/train queues, minimap alerts, and a persistent connection/recovery indicator.
- Mouse and keyboard affordances have chat-command equivalents. Invalid actions explain the remedy.
- Frames anchor and scale safely at 1024x768 through ultrawide resolutions, respect UI scale, restore to a visible position, and do not capture movement keys while typing.
- Snapshot/delta rendering is deterministic under duplicate, missing, re-ordered, and reconnect traffic.
- The addon package, changelog, installation script, protocol fixtures, and Lua tests are versioned in this repository.
