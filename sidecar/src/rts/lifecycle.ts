import { createHash } from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { activateSimulation, type MatchStatus, type SimulationEvent, type SimulationState } from "./simulation.ts";
import { systemClock, type Clock } from "./testing.ts";

export const RTS_MATCH_TIMEOUT_MS = 20 * 60 * 1_000;
export const RTS_CHALLENGE_TIMEOUT_MS = 90 * 1_000;
export const RTS_RECONNECT_GRACE_MS = 90 * 1_000;
export const RTS_LEASE_TTL_MS = 15 * 1_000;
export const RTS_MAX_CONCURRENT_MATCHES = 10;

const LIVE_STATUSES: readonly MatchStatus[] = [
  "pending", "provisioning", "active", "finishing", "recovering",
];

const TRANSITIONS: Readonly<Record<MatchStatus, readonly MatchStatus[]>> = {
  pending: ["provisioning", "expired", "aborted"],
  provisioning: ["active", "recovering", "aborted"],
  active: ["finishing", "recovering", "expired", "aborted"],
  finishing: ["completed", "recovering", "aborted"],
  recovering: ["active", "finishing", "aborted"],
  completed: [],
  expired: [],
  aborted: [],
};

export interface ParticipantOrigin {
  actorId: string;
  map: number;
  x: number;
  y: number;
  z: number;
  orientation: number;
  scale: number;
}

export interface ProvisionMatchInput {
  matchId: string;
  epoch: number;
  arenaId: number;
  arenaRevision: string;
  serverId: string;
  origins: ParticipantOrigin[];
  leaseTtlMs?: number;
}

export interface LifecycleResult {
  matchId: string;
  epoch: number;
  status: MatchStatus;
  stateVersion: number;
  leaseExpiresAtMs: number | null;
  cleanupState: "pending" | "running" | "complete" | "failed";
  duplicate: boolean;
}

export interface RestoreParticipantAction extends ParticipantOrigin {
  type: "restore_participant";
}

export interface FinishMatchInput {
  matchId: string;
  epoch: number;
  serverId: string;
  terminalStatus: "completed" | "expired" | "aborted";
  reason: string;
  winnerTeamId?: "team_a" | "team_b" | null;
}

export interface FinishMatchResult extends LifecycleResult {
  restore: RestoreParticipantAction[];
}

export class LifecycleError extends Error {
  constructor(
    public readonly code:
      | "match_not_found"
      | "wrong_epoch"
      | "invalid_state"
      | "arena_unavailable"
      | "lease_conflict"
      | "not_lease_owner",
    message: string,
  ) {
    super(message);
  }
}

interface MatchRow extends RowDataPacket {
  id: string;
  status: MatchStatus;
  state_version: number;
  epoch: number;
  arena_id: number;
  arena_revision: string;
  lease_owner: string | null;
  lease_expires_ms: number | null;
  cleanup_state: LifecycleResult["cleanupState"];
}

interface SnapshotRow extends RowDataPacket {
  state_json: string | SimulationState;
}

interface OriginRow extends RowDataPacket {
  actor_id: string;
  original_map: number;
  original_x: number;
  original_y: number;
  original_z: number;
  original_o: number;
  original_scale: number;
}

function parseState(value: string | SimulationState): SimulationState {
  return structuredClone(typeof value === "string" ? JSON.parse(value) as SimulationState : value);
}

function checksum(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertFiniteOrigin(origin: ParticipantOrigin): void {
  if (!origin.actorId || origin.actorId.length > 128) {
    throw new LifecycleError("invalid_state", "participant actor identity is invalid");
  }
  const values = [origin.map, origin.x, origin.y, origin.z, origin.orientation, origin.scale];
  if (!values.every(Number.isFinite) || origin.scale <= 0) {
    throw new LifecycleError("invalid_state", "participant origin is invalid");
  }
}

function assertTransition(from: MatchStatus, to: MatchStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new LifecycleError("invalid_state", `cannot transition RTS match from ${from} to ${to}`);
  }
}

function lifecycleEvent(
  state: SimulationState,
  type: string,
  nowMs: number,
  payload: Record<string, unknown>,
): SimulationEvent {
  state.nextEventSequence += 1;
  return {
    sequence: state.nextEventSequence,
    type,
    atMs: nowMs,
    actorId: null,
    entityId: null,
    payload,
  };
}

export class RtsLifecycleService {
  private readonly clock: Clock;

  constructor(
    private readonly poolProvider: () => Pool,
    clock: Clock = systemClock,
  ) {
    this.clock = clock;
  }

  async provision(input: ProvisionMatchInput): Promise<LifecycleResult> {
    if (!Number.isInteger(input.epoch) || input.epoch <= 0) {
      throw new LifecycleError("wrong_epoch", "match epoch must be positive");
    }
    input.origins.forEach(assertFiniteOrigin);
    const nowMs = this.clock.now();
    const ttl = Math.max(5_000, Math.min(input.leaseTtlMs ?? RTS_LEASE_TTL_MS, 60_000));
    const expiresAtMs = nowMs + ttl;
    return this.transaction(async (connection) => {
      const [runtimeRows] = await connection.execute<Array<RowDataPacket & { draining: number }>>(
        "SELECT draining FROM rts_v2_runtime_server WHERE server_id = ? FOR UPDATE",
        [input.serverId],
      );
      if (Number(runtimeRows[0]?.draining ?? 0) !== 0) {
        throw new LifecycleError("arena_unavailable", "RTS runtime is drained for deployment");
      }
      const row = await this.lockMatch(connection, input.matchId);
      this.assertEpoch(row, input.epoch);
      if (row.status === "provisioning" && row.lease_owner === input.serverId &&
          (row.lease_expires_ms ?? 0) > nowMs) {
        return this.result(row, true);
      }
      if (row.status !== "pending" && row.status !== "recovering" &&
          !(row.status === "provisioning" && (!row.lease_owner || (row.lease_expires_ms ?? 0) <= nowMs))) {
        if (!(row.status === "active" && (!row.lease_owner || (row.lease_expires_ms ?? 0) <= nowMs))) {
          throw new LifecycleError("invalid_state", "only unleased active/provisioning, pending, or recovering matches can be provisioned");
        }
      }

      await connection.execute(
        "DELETE FROM rts_v2_arena_lease WHERE expires_at <= ?",
        [new Date(nowMs)],
      );
      const [capacity] = await connection.execute<Array<RowDataPacket & { count: number }>>(
        "SELECT COUNT(*) AS count FROM rts_v2_arena_lease WHERE expires_at > ? FOR UPDATE",
        [new Date(nowMs)],
      );
      if (Number(capacity[0]?.count ?? 0) >= RTS_MAX_CONCURRENT_MATCHES) {
        throw new LifecycleError("arena_unavailable", "RTS concurrent match capacity is full");
      }
      const [leases] = await connection.execute<Array<RowDataPacket & { match_id: string; expires_ms: number }>>(
        `SELECT match_id, CAST(UNIX_TIMESTAMP(expires_at) * 1000 AS UNSIGNED) AS expires_ms
         FROM rts_v2_arena_lease
         WHERE arena_id = ? AND arena_revision = ? FOR UPDATE`,
        [input.arenaId, input.arenaRevision],
      );
      const lease = leases[0];
      if (lease && lease.match_id !== input.matchId && Number(lease.expires_ms) > nowMs) {
        throw new LifecycleError("arena_unavailable", "requested RTS arena already has a live lease");
      }

      await connection.execute(
        `INSERT INTO rts_v2_arena_lease
          (arena_id, arena_revision, match_id, epoch, lease_owner, expires_at, heartbeat_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE match_id = VALUES(match_id), epoch = VALUES(epoch),
           lease_owner = VALUES(lease_owner), expires_at = VALUES(expires_at),
           heartbeat_at = VALUES(heartbeat_at)`,
        [input.arenaId, input.arenaRevision, input.matchId, input.epoch, input.serverId,
          new Date(expiresAtMs), new Date(nowMs)],
      );
      for (const origin of input.origins) {
        await connection.execute(
          `UPDATE rts_v2_participant SET
             original_map = COALESCE(original_map, ?),
             original_x = COALESCE(original_x, ?),
             original_y = COALESCE(original_y, ?),
             original_z = COALESCE(original_z, ?),
             original_o = COALESCE(original_o, ?),
             original_scale = COALESCE(original_scale, ?),
             joined_at = COALESCE(joined_at, ?), connection_state = 'connected'
           WHERE match_id = ? AND actor_id = ?`,
          [origin.map, origin.x, origin.y, origin.z, origin.orientation, origin.scale,
            new Date(nowMs), input.matchId, origin.actorId],
        );
      }
      const updated = await this.transitionLocked(connection, row, "provisioning", nowMs, {
        eventType: "match_provisioning",
        eventPayload: { server_id: input.serverId, arena_id: input.arenaId },
        leaseOwner: input.serverId,
        leaseExpiresAtMs: expiresAtMs,
        cleanupState: "pending",
      });
      return this.result(updated, false);
    });
  }

  async activate(matchId: string, epoch: number, serverId: string): Promise<LifecycleResult> {
    const nowMs = this.clock.now();
    return this.transaction(async (connection) => {
      const row = await this.lockMatch(connection, matchId);
      this.assertEpoch(row, epoch);
      this.assertLease(row, serverId, nowMs);
      if (row.status === "active") return this.result(row, true);
      assertTransition(row.status, "active");
      const updated = await this.transitionLocked(connection, row, "active", nowMs, {
        eventType: row.status === "recovering" ? "match_resumed" : "match_active",
        eventPayload: { server_id: serverId },
        leaseOwner: serverId,
        leaseExpiresAtMs: nowMs + RTS_LEASE_TTL_MS,
        startedAtMs: nowMs,
        timeoutAtMs: nowMs + RTS_MATCH_TIMEOUT_MS,
      });
      await this.upsertLeaseExpiry(connection, updated, serverId, nowMs + RTS_LEASE_TTL_MS, nowMs);
      return this.result(updated, false);
    });
  }

  async heartbeat(matchId: string, epoch: number, serverId: string, ttlMs = RTS_LEASE_TTL_MS): Promise<LifecycleResult> {
    const nowMs = this.clock.now();
    const expiresAtMs = nowMs + Math.max(5_000, Math.min(ttlMs, 60_000));
    return this.transaction(async (connection) => {
      const row = await this.lockMatch(connection, matchId);
      this.assertEpoch(row, epoch);
      if (!LIVE_STATUSES.includes(row.status)) {
        throw new LifecycleError("invalid_state", "terminal RTS matches cannot renew a lease");
      }
      if (row.lease_owner && row.lease_owner !== serverId && (row.lease_expires_ms ?? 0) > nowMs) {
        throw new LifecycleError("lease_conflict", "another runtime owns this RTS match lease");
      }
      await this.upsertLeaseExpiry(connection, row, serverId, expiresAtMs, nowMs);
      await connection.execute(
        `UPDATE rts_v2_match SET lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?
         WHERE id = ? AND epoch = ?`,
        [serverId, new Date(expiresAtMs), new Date(nowMs), matchId, epoch],
      );
      return {
        ...this.result(row, false),
        leaseExpiresAtMs: expiresAtMs,
      };
    });
  }

  async markConnection(
    matchId: string,
    epoch: number,
    actorId: string,
    state: "connected" | "disconnected" | "restored",
  ): Promise<{ reconnectDeadlineMs: number | null }> {
    const nowMs = this.clock.now();
    return this.transaction(async (connection) => {
      const row = await this.lockMatch(connection, matchId);
      this.assertEpoch(row, epoch);
      if (!LIVE_STATUSES.includes(row.status) && state !== "restored") {
        throw new LifecycleError("invalid_state", "terminal match connection state is immutable");
      }
      const [result] = await connection.execute<import("mysql2/promise").ResultSetHeader>(
        `UPDATE rts_v2_participant SET connection_state = ?,
           left_at = CASE WHEN ? = 'disconnected' THEN ? ELSE left_at END,
           joined_at = CASE WHEN ? = 'connected' THEN ? ELSE joined_at END
         WHERE match_id = ? AND actor_id = ?`,
        [state, state, new Date(nowMs), state, new Date(nowMs), matchId, actorId],
      );
      if (result.affectedRows !== 1) {
        throw new LifecycleError("invalid_state", "actor is not a match participant");
      }
      return { reconnectDeadlineMs: state === "disconnected" ? nowMs + RTS_RECONNECT_GRACE_MS : null };
    });
  }

  async beginFinish(matchId: string, epoch: number, serverId: string, reason: string): Promise<LifecycleResult> {
    const nowMs = this.clock.now();
    return this.transaction(async (connection) => {
      const row = await this.lockMatch(connection, matchId);
      this.assertEpoch(row, epoch);
      this.assertLease(row, serverId, nowMs);
      if (row.status === "finishing") return this.result(row, true);
      assertTransition(row.status, "finishing");
      const updated = await this.transitionLocked(connection, row, "finishing", nowMs, {
        eventType: "match_finishing",
        eventPayload: { reason },
        cleanupState: "running",
      });
      return this.result(updated, false);
    });
  }

  async finish(input: FinishMatchInput): Promise<FinishMatchResult> {
    const nowMs = this.clock.now();
    return this.transaction(async (connection) => {
      const row = await this.lockMatch(connection, input.matchId);
      this.assertEpoch(row, input.epoch);
      if (row.status === input.terminalStatus && row.cleanup_state === "complete") {
        return { ...this.result(row, true), restore: [] };
      }
      if (row.lease_owner && row.lease_owner !== input.serverId && (row.lease_expires_ms ?? 0) > nowMs) {
        throw new LifecycleError("not_lease_owner", "only the owning runtime can finish this match");
      }
      if (row.status === input.terminalStatus) {
        // The deterministic simulation may have committed the terminal state
        // before the native runtime finishes despawn/origin restoration.
        // Re-enter the same status only to close that persisted cleanup phase.
      } else if (input.terminalStatus === "completed") {
        assertTransition(row.status, "completed");
      } else if (!TRANSITIONS[row.status].includes(input.terminalStatus) && row.status !== "finishing") {
        throw new LifecycleError("invalid_state", `cannot terminate ${row.status} as ${input.terminalStatus}`);
      }
      const restore = await this.restoreActions(connection, input.matchId);
      const updated = await this.transitionLocked(connection, row, input.terminalStatus, nowMs, {
        eventType: "match_terminal",
        eventPayload: { reason: input.reason, status: input.terminalStatus },
        cleanupState: "complete",
        finishedAtMs: nowMs,
        finishReason: input.reason,
        winnerTeamId: input.winnerTeamId ?? null,
        leaseOwner: null,
        leaseExpiresAtMs: null,
      });
      await connection.execute("DELETE FROM rts_v2_arena_lease WHERE match_id = ? AND epoch = ?", [input.matchId, input.epoch]);
      await connection.execute(
        `UPDATE rts_v2_participant SET connection_state = 'restore_pending', left_at = COALESCE(left_at, ?)
         WHERE match_id = ?`,
        [new Date(nowMs), input.matchId],
      );
      return { ...this.result(updated, false), restore };
    });
  }

  async recoverExpiredLeases(serverId: string): Promise<Array<{ matchId: string; epoch: number; status: MatchStatus }>> {
    const nowMs = this.clock.now();
    return this.transaction(async (connection) => {
      const [rows] = await connection.execute<MatchRow[]>(
        `SELECT id, status, state_version, epoch, arena_id, arena_revision,
           lease_owner, CAST(UNIX_TIMESTAMP(lease_expires_at) * 1000 AS UNSIGNED) AS lease_expires_ms,
           cleanup_state
         FROM rts_v2_match
         WHERE status IN ('provisioning','active','finishing','recovering')
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         ORDER BY created_at ASC FOR UPDATE`,
        [new Date(nowMs)],
      );
      const recovered: Array<{ matchId: string; epoch: number; status: MatchStatus }> = [];
      for (const row of rows) {
        if (row.status !== "recovering") {
          const updated = await this.transitionLocked(connection, row, "recovering", nowMs, {
            eventType: "match_recovering",
            eventPayload: { server_id: serverId, previous_owner: row.lease_owner },
            leaseOwner: null,
            leaseExpiresAtMs: null,
          });
          recovered.push({ matchId: updated.id, epoch: updated.epoch, status: updated.status });
        } else {
          recovered.push({ matchId: row.id, epoch: row.epoch, status: row.status });
        }
      }
      await connection.execute("DELETE FROM rts_v2_arena_lease WHERE expires_at <= ?", [new Date(nowMs)]);
      return recovered;
    });
  }

  private async transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
    const connection = await this.poolProvider().getConnection();
    try {
      await connection.beginTransaction();
      const value = await work(connection);
      await connection.commit();
      return value;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async lockMatch(connection: PoolConnection, matchId: string): Promise<MatchRow> {
    const [rows] = await connection.execute<MatchRow[]>(
      `SELECT id, status, state_version, epoch, arena_id, arena_revision,
         lease_owner, CAST(UNIX_TIMESTAMP(lease_expires_at) * 1000 AS UNSIGNED) AS lease_expires_ms,
         cleanup_state
       FROM rts_v2_match WHERE id = ? FOR UPDATE`,
      [matchId],
    );
    if (!rows[0]) throw new LifecycleError("match_not_found", "RTS match was not found");
    return rows[0];
  }

  private assertEpoch(row: MatchRow, epoch: number): void {
    if (Number(row.epoch) !== epoch) throw new LifecycleError("wrong_epoch", "stale RTS match epoch");
  }

  private assertLease(row: MatchRow, serverId: string, nowMs: number): void {
    if (row.lease_owner !== serverId || (row.lease_expires_ms ?? 0) <= nowMs) {
      throw new LifecycleError("not_lease_owner", "runtime does not own a live lease for this match");
    }
  }

  private result(row: MatchRow, duplicate: boolean): LifecycleResult {
    return {
      matchId: row.id,
      epoch: Number(row.epoch),
      status: row.status,
      stateVersion: Number(row.state_version),
      leaseExpiresAtMs: row.lease_expires_ms === null ? null : Number(row.lease_expires_ms),
      cleanupState: row.cleanup_state,
      duplicate,
    };
  }

  private async upsertLeaseExpiry(
    connection: PoolConnection,
    row: MatchRow,
    serverId: string,
    expiresAtMs: number,
    nowMs: number,
  ): Promise<void> {
    await connection.execute(
      `INSERT INTO rts_v2_arena_lease
        (arena_id, arena_revision, match_id, epoch, lease_owner, expires_at, heartbeat_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         match_id = IF(expires_at <= VALUES(heartbeat_at) OR match_id = VALUES(match_id), VALUES(match_id), match_id),
         epoch = IF(expires_at <= VALUES(heartbeat_at) OR match_id = VALUES(match_id), VALUES(epoch), epoch),
         lease_owner = IF(expires_at <= VALUES(heartbeat_at) OR match_id = VALUES(match_id), VALUES(lease_owner), lease_owner),
         expires_at = IF(match_id = VALUES(match_id), VALUES(expires_at), expires_at),
         heartbeat_at = IF(match_id = VALUES(match_id), VALUES(heartbeat_at), heartbeat_at)`,
      [row.arena_id, row.arena_revision, row.id, row.epoch, serverId, new Date(expiresAtMs), new Date(nowMs)],
    );
  }

  private async transitionLocked(
    connection: PoolConnection,
    row: MatchRow,
    to: MatchStatus,
    nowMs: number,
    options: {
      eventType: string;
      eventPayload: Record<string, unknown>;
      leaseOwner?: string | null;
      leaseExpiresAtMs?: number | null;
      cleanupState?: LifecycleResult["cleanupState"];
      startedAtMs?: number;
      timeoutAtMs?: number;
      finishedAtMs?: number;
      finishReason?: string;
      winnerTeamId?: string | null;
    },
  ): Promise<MatchRow> {
    if (row.status !== to) assertTransition(row.status, to);
    const [snapshots] = await connection.execute<SnapshotRow[]>(
      `SELECT state_json FROM rts_v2_snapshot
       WHERE match_id = ? ORDER BY state_version DESC LIMIT 1 FOR UPDATE`,
      [row.id],
    );
    if (!snapshots[0]) throw new LifecycleError("invalid_state", "RTS match snapshot is missing");
    const state = parseState(snapshots[0].state_json);
    const emitted: SimulationEvent[] = [];
    if (to === "active" && state.status !== "active") {
      emitted.push(...activateSimulation(state, nowMs));
    } else {
      state.status = to;
    }
    state.stateVersion = Number(row.state_version) + 1;
    if (options.startedAtMs !== undefined && state.startedAtMs === null) state.startedAtMs = options.startedAtMs;
    if (options.timeoutAtMs !== undefined && state.timeoutAtMs === null) state.timeoutAtMs = options.timeoutAtMs;
    if (options.finishedAtMs !== undefined) state.finishedAtMs = options.finishedAtMs;
    if (options.finishReason !== undefined) state.finishReason = options.finishReason;
    if (options.winnerTeamId !== undefined) state.winnerTeamId = options.winnerTeamId as SimulationState["winnerTeamId"];
    emitted.push(lifecycleEvent(state, options.eventType, nowMs, options.eventPayload));
    const stateJson = JSON.stringify(state);

    await connection.execute(
      `UPDATE rts_v2_match SET status = ?, state_version = ?,
         lease_owner = COALESCE(?, lease_owner),
         lease_expires_at = CASE WHEN ? = 1 THEN ? ELSE lease_expires_at END,
         cleanup_state = COALESCE(?, cleanup_state),
         heartbeat_at = ?,
         started_at = COALESCE(started_at, ?), timeout_at = COALESCE(timeout_at, ?),
         finished_at = COALESCE(?, finished_at), finish_reason = COALESCE(?, finish_reason),
         winner_team_id = COALESCE(?, winner_team_id)
       WHERE id = ? AND epoch = ?`,
      [
        to, state.stateVersion, options.leaseOwner ?? null,
        Object.hasOwn(options, "leaseExpiresAtMs") ? 1 : 0,
        options.leaseExpiresAtMs === null || options.leaseExpiresAtMs === undefined ? null : new Date(options.leaseExpiresAtMs),
        options.cleanupState ?? null, new Date(nowMs),
        options.startedAtMs === undefined ? null : new Date(options.startedAtMs),
        options.timeoutAtMs === undefined ? null : new Date(options.timeoutAtMs),
        options.finishedAtMs === undefined ? null : new Date(options.finishedAtMs),
        options.finishReason ?? null, options.winnerTeamId ?? null, row.id, row.epoch,
      ],
    );
    if (Object.hasOwn(options, "leaseOwner") && options.leaseOwner === null) {
      await connection.execute("UPDATE rts_v2_match SET lease_owner = NULL WHERE id = ?", [row.id]);
    }
    await connection.execute(
      `INSERT INTO rts_v2_snapshot
        (match_id, epoch, state_version, simulation_revision, state_json, checksum)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [row.id, row.epoch, state.stateVersion, state.simulationRevision, stateJson, checksum(stateJson)],
    );
    for (const event of emitted) {
      await connection.execute(
        `INSERT INTO rts_v2_event
          (match_id, epoch, sequence, event_type, actor_id, entity_id, payload_json, occurred_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [row.id, row.epoch, event.sequence, event.type, event.actorId, event.entityId,
          JSON.stringify(event.payload), event.atMs],
      );
    }
    return {
      ...row,
      status: to,
      state_version: state.stateVersion,
      lease_owner: Object.hasOwn(options, "leaseOwner") ? (options.leaseOwner ?? null) : row.lease_owner,
      lease_expires_ms: Object.hasOwn(options, "leaseExpiresAtMs") ? (options.leaseExpiresAtMs ?? null) : row.lease_expires_ms,
      cleanup_state: options.cleanupState ?? row.cleanup_state,
    };
  }

  private async restoreActions(connection: PoolConnection, matchId: string): Promise<RestoreParticipantAction[]> {
    const [rows] = await connection.execute<OriginRow[]>(
      `SELECT actor_id, original_map, original_x, original_y, original_z,
         original_o, original_scale
       FROM rts_v2_participant WHERE match_id = ? AND original_map IS NOT NULL`,
      [matchId],
    );
    return rows.map((row) => ({
      type: "restore_participant",
      actorId: row.actor_id,
      map: Number(row.original_map),
      x: Number(row.original_x),
      y: Number(row.original_y),
      z: Number(row.original_z),
      orientation: Number(row.original_o),
      scale: Number(row.original_scale),
    }));
  }
}

export function isLiveMatchStatus(status: MatchStatus): boolean {
  return LIVE_STATUSES.includes(status);
}

export function canTransition(from: MatchStatus, to: MatchStatus): boolean {
  return TRANSITIONS[from].includes(to);
}
