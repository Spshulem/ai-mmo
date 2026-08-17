import { createHash } from "node:crypto";
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { SimulationEvent, SimulationState } from "./simulation.ts";

export interface CommandLedgerEntry {
  commandId: string;
  matchId: string;
  epoch: number;
  actorId: string;
  expectedVersion: number;
  committedVersion: number;
  type: string;
  intent: unknown;
  status: "accepted" | "rejected";
  result: unknown;
  createdAtMs: number;
}

export interface StoreTransactionContext {
  state: SimulationState;
  priorCommand: CommandLedgerEntry | null;
}

export interface StoreMutation<T> {
  value: T;
  state?: SimulationState;
  command?: CommandLedgerEntry;
  events?: SimulationEvent[];
}

export interface RtsStore {
  create(state: SimulationState): Promise<SimulationState>;
  get(matchId: string): Promise<SimulationState | null>;
  transact<T>(
    matchId: string,
    commandId: string | null,
    operation: (context: StoreTransactionContext) => StoreMutation<T> | Promise<StoreMutation<T>>,
  ): Promise<T>;
}

export class MatchNotFoundError extends Error {
  constructor(public readonly matchId: string) {
    super(`RTS match ${matchId} was not found`);
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryRtsStore implements RtsStore {
  private readonly matches = new Map<string, SimulationState>();
  private readonly commands = new Map<string, Map<string, CommandLedgerEntry>>();
  private readonly eventLogs = new Map<string, SimulationEvent[]>();
  private readonly locks = new Map<string, Promise<void>>();

  async create(state: SimulationState): Promise<SimulationState> {
    return this.withLock(state.matchId, async () => {
      const existing = this.matches.get(state.matchId);
      if (existing) return clone(existing);
      this.matches.set(state.matchId, clone(state));
      this.commands.set(state.matchId, new Map());
      this.eventLogs.set(state.matchId, []);
      return clone(state);
    });
  }

  async get(matchId: string): Promise<SimulationState | null> {
    const state = this.matches.get(matchId);
    return state ? clone(state) : null;
  }

  async transact<T>(
    matchId: string,
    commandId: string | null,
    operation: (context: StoreTransactionContext) => StoreMutation<T> | Promise<StoreMutation<T>>,
  ): Promise<T> {
    return this.withLock(matchId, async () => {
      const stored = this.matches.get(matchId);
      if (!stored) throw new MatchNotFoundError(matchId);
      const ledger = this.commands.get(matchId) ?? new Map<string, CommandLedgerEntry>();
      const context: StoreTransactionContext = {
        state: clone(stored),
        priorCommand: commandId ? clone(ledger.get(commandId) ?? null) : null,
      };
      const mutation = await operation(context);
      if (mutation.state) this.matches.set(matchId, clone(mutation.state));
      if (mutation.command && !ledger.has(mutation.command.commandId)) {
        ledger.set(mutation.command.commandId, clone(mutation.command));
        this.commands.set(matchId, ledger);
      }
      if (mutation.events?.length) {
        const events = this.eventLogs.get(matchId) ?? [];
        events.push(...clone(mutation.events));
        this.eventLogs.set(matchId, events);
      }
      return clone(mutation.value);
    });
  }

  async command(matchId: string, commandId: string): Promise<CommandLedgerEntry | null> {
    return clone(this.commands.get(matchId)?.get(commandId) ?? null);
  }

  async events(matchId: string): Promise<SimulationEvent[]> {
    return clone(this.eventLogs.get(matchId) ?? []);
  }

  private async withLock<T>(matchId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(matchId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.locks.set(matchId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.locks.get(matchId) === current) this.locks.delete(matchId);
    }
  }
}

interface SnapshotRow extends RowDataPacket {
  state_json: string | SimulationState;
}

interface CommandRow extends RowDataPacket {
  command_id: string;
  match_id: string;
  epoch: number;
  actor_id: string;
  expected_version: number;
  committed_version: number;
  command_type: string;
  intent_json: string | unknown;
  status: "accepted" | "rejected";
  result_json: string | unknown;
  created_at_ms: number;
}

function parseJson<T>(value: string | T): T {
  return typeof value === "string" ? JSON.parse(value) as T : value;
}

function checksum(stateJson: string): string {
  return createHash("sha256").update(stateJson).digest("hex");
}

function commandFromRow(row: CommandRow): CommandLedgerEntry {
  return {
    commandId: row.command_id,
    matchId: row.match_id,
    epoch: Number(row.epoch),
    actorId: row.actor_id,
    expectedVersion: Number(row.expected_version),
    committedVersion: Number(row.committed_version),
    type: row.command_type,
    intent: parseJson(row.intent_json),
    status: row.status,
    result: parseJson(row.result_json),
    createdAtMs: Number(row.created_at_ms),
  };
}

export class MysqlRtsStore implements RtsStore {
  constructor(private readonly poolProvider: () => Pool) {}

  async create(state: SimulationState): Promise<SimulationState> {
    const connection = await this.poolProvider().getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute<Array<RowDataPacket & { id: string }>>(
        "SELECT id FROM rts_v2_match WHERE id = ? FOR UPDATE",
        [state.matchId],
      );
      if (rows[0]) {
        const existing = await this.loadState(connection, state.matchId);
        await connection.commit();
        if (!existing) throw new Error("existing RTS match has no snapshot");
        return existing;
      }
      await connection.execute(
        `INSERT INTO rts_v2_match
          (id, mode, status, state_version, epoch, arena_id, arena_revision,
           difficulty, seed, simulation_revision, created_at, started_at, timeout_at,
           finished_at, winner_team_id, finish_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        this.matchParams(state),
      );
      await this.persistState(connection, state, false);
      await connection.commit();
      return clone(state);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async get(matchId: string): Promise<SimulationState | null> {
    const connection = await this.poolProvider().getConnection();
    try {
      return await this.loadState(connection, matchId);
    } finally {
      connection.release();
    }
  }

  async transact<T>(
    matchId: string,
    commandId: string | null,
    operation: (context: StoreTransactionContext) => StoreMutation<T> | Promise<StoreMutation<T>>,
  ): Promise<T> {
    const connection = await this.poolProvider().getConnection();
    try {
      await connection.beginTransaction();
      const [matches] = await connection.execute<Array<RowDataPacket & { id: string }>>(
        "SELECT id FROM rts_v2_match WHERE id = ? FOR UPDATE",
        [matchId],
      );
      if (!matches[0]) throw new MatchNotFoundError(matchId);
      const state = await this.loadState(connection, matchId, true);
      if (!state) throw new Error("RTS match has no persisted snapshot");
      let priorCommand: CommandLedgerEntry | null = null;
      if (commandId) {
        const [commands] = await connection.execute<CommandRow[]>(
          `SELECT command_id, match_id, epoch, actor_id, expected_version,
                  committed_version, command_type, intent_json, status,
                  result_json, created_at_ms
           FROM rts_v2_command WHERE match_id = ? AND command_id = ?`,
          [matchId, commandId],
        );
        priorCommand = commands[0] ? commandFromRow(commands[0]) : null;
      }
      const mutation = await operation({ state, priorCommand });
      if (mutation.state) await this.persistState(connection, mutation.state, true);
      if (mutation.command && !priorCommand) await this.persistCommand(connection, mutation.command);
      if (mutation.events?.length) await this.persistEvents(connection, matchId, mutation.events);
      await connection.commit();
      return clone(mutation.value);
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  private async loadState(
    connection: PoolConnection,
    matchId: string,
    forUpdate = false,
  ): Promise<SimulationState | null> {
    const [rows] = await connection.execute<SnapshotRow[]>(
      `SELECT state_json FROM rts_v2_snapshot
       WHERE match_id = ? ORDER BY state_version DESC LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [matchId],
    );
    return rows[0] ? clone(parseJson<SimulationState>(rows[0].state_json)) : null;
  }

  private matchParams(state: SimulationState): Array<string | number | Date | null> {
    return [
      state.matchId, state.mode, state.status, state.stateVersion, state.epoch,
      state.arenaId, state.arenaRevision, state.difficulty, state.seed, state.simulationRevision,
      new Date(state.createdAtMs), state.startedAtMs === null ? null : new Date(state.startedAtMs),
      state.timeoutAtMs === null ? null : new Date(state.timeoutAtMs),
      state.finishedAtMs === null ? null : new Date(state.finishedAtMs),
      state.winnerTeamId, state.finishReason,
    ];
  }

  private async persistState(
    connection: PoolConnection,
    state: SimulationState,
    updateMatch: boolean,
  ): Promise<void> {
    if (updateMatch) {
      await connection.execute(
        `UPDATE rts_v2_match SET mode = ?, status = ?, state_version = ?, epoch = ?,
           arena_id = ?, arena_revision = ?, difficulty = ?, seed = ?, simulation_revision = ?,
           created_at = ?, started_at = ?, timeout_at = ?, finished_at = ?,
           winner_team_id = ?, finish_reason = ? WHERE id = ?`,
        [
          state.mode, state.status, state.stateVersion, state.epoch, state.arenaId,
          state.arenaRevision, state.difficulty, state.seed, state.simulationRevision,
          new Date(state.createdAtMs), state.startedAtMs === null ? null : new Date(state.startedAtMs),
          state.timeoutAtMs === null ? null : new Date(state.timeoutAtMs),
          state.finishedAtMs === null ? null : new Date(state.finishedAtMs),
          state.winnerTeamId, state.finishReason, state.matchId,
        ],
      );
    }
    const participants = Object.values(state.participants);
    if (participants.length > 0) {
      const placeholders = participants.map(() => "?").join(", ");
      await connection.execute(
        `DELETE FROM rts_v2_participant
         WHERE match_id = ? AND actor_id NOT IN (${placeholders})`,
        [state.matchId, ...participants.map((participant) => participant.actorId)],
      );
    }
    for (const participant of participants) {
      await connection.execute(
        `INSERT INTO rts_v2_participant
          (match_id, actor_id, team_id, commander_type, soul_id, result)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE team_id = VALUES(team_id),
           commander_type = VALUES(commander_type), soul_id = VALUES(soul_id),
           result = VALUES(result)`,
        [state.matchId, participant.actorId, participant.teamId, participant.commanderType,
          participant.soulId ?? null, participant.result],
      );
    }
    for (const team of Object.values(state.teams)) {
      await connection.execute(
        `INSERT INTO rts_v2_team_state
          (match_id, team_id, gold, wood, stone, food_used, food_reserved,
           food_cap, upgrades_json, lock_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE gold = VALUES(gold), wood = VALUES(wood),
           stone = VALUES(stone), food_used = VALUES(food_used),
           food_reserved = VALUES(food_reserved), food_cap = VALUES(food_cap),
           upgrades_json = VALUES(upgrades_json), lock_version = VALUES(lock_version)`,
        [
          state.matchId, team.id, team.resources.gold, team.resources.wood,
          team.resources.stone, team.foodUsed, team.foodReserved, team.foodCap,
          JSON.stringify(team.upgrades), state.stateVersion,
        ],
      );
    }
    for (const entity of Object.values(state.entities)) {
      await connection.execute(
        `INSERT INTO rts_v2_entity
          (id, match_id, epoch, team_id, owner_id, category, blueprint_id,
           blueprint_revision, x, y, health, max_health, entity_state,
           is_primary, native_guid, spawn_revision, queue_json, lock_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
         ON DUPLICATE KEY UPDATE team_id = VALUES(team_id), owner_id = VALUES(owner_id),
           x = VALUES(x), y = VALUES(y), health = VALUES(health),
           max_health = VALUES(max_health), entity_state = VALUES(entity_state),
           is_primary = VALUES(is_primary), queue_json = VALUES(queue_json),
           lock_version = VALUES(lock_version)`,
        [
          entity.id, state.matchId, state.epoch, entity.teamId, entity.ownerId,
          entity.category, entity.blueprintId, entity.blueprintRevision,
          entity.position.x, entity.position.y, entity.health, entity.maxHealth,
          entity.state, entity.primary,
          JSON.stringify({
            group: entity.group, cooldownUntilMs: entity.cooldownUntilMs,
            lastActionAtMs: entity.lastActionAtMs, order: entity.order,
            carrying: entity.carrying, remaining: entity.remaining,
          }),
          state.stateVersion,
        ],
      );
    }
    const stateJson = JSON.stringify(state);
    await connection.execute(
      `INSERT INTO rts_v2_snapshot
        (match_id, epoch, state_version, simulation_revision, state_json, checksum)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), checksum = VALUES(checksum)`,
      [state.matchId, state.epoch, state.stateVersion, state.simulationRevision, stateJson, checksum(stateJson)],
    );
  }

  private async persistCommand(connection: PoolConnection, command: CommandLedgerEntry): Promise<void> {
    await connection.execute<ResultSetHeader>(
      `INSERT INTO rts_v2_command
        (command_id, match_id, epoch, actor_id, expected_version,
         committed_version, command_type, intent_json, status, result_json,
         created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        command.commandId, command.matchId, command.epoch, command.actorId,
        command.expectedVersion, command.committedVersion, command.type,
        JSON.stringify(command.intent), command.status, JSON.stringify(command.result),
        command.createdAtMs,
      ],
    );
  }

  private async persistEvents(
    connection: PoolConnection,
    matchId: string,
    events: SimulationEvent[],
  ): Promise<void> {
    for (const event of events) {
      await connection.execute(
        `INSERT INTO rts_v2_event
          (match_id, epoch, sequence, event_type, actor_id, entity_id,
           payload_json, occurred_at_ms)
         SELECT ?, epoch, ?, ?, ?, ?, ?, ? FROM rts_v2_match WHERE id = ?`,
        [
          matchId, event.sequence, event.type, event.actorId, event.entityId,
          JSON.stringify(event.payload), event.atMs, matchId,
        ],
      );
    }
  }
}
