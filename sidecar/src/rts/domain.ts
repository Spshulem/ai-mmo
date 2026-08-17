import {
  SimulationError,
  activateSimulation,
  advanceSimulation,
  applyIntent,
  createSimulation,
  publicSnapshot,
  resourcesInvariant,
  type MatchMode,
  type ParticipantState,
  type RtsIntent,
  type SimulationEvent,
  type SimulationState,
} from "./simulation.ts";
import {
  MatchNotFoundError,
  type CommandLedgerEntry,
  type RtsStore,
  type StoreMutation,
} from "./store.ts";
import { randomIdFactory, systemClock, type Clock, type IdFactory } from "./testing.ts";

export type RtsErrorCode =
  | "unauthorized"
  | "rate_limited"
  | "match_not_found"
  | "wrong_epoch"
  | "invalid_state"
  | "stale_version"
  | "not_participant"
  | "not_owner"
  | "invalid_target"
  | "out_of_range"
  | "cooldown"
  | "insufficient_resources"
  | "food_cap"
  | "queue_full"
  | "arena_unavailable"
  | "internal_retryable";

export interface RtsCommandEnvelope {
  command_id: string;
  epoch: number;
  actor_id: string;
  expected_version: number;
  intent: RtsIntent;
}

export interface AcceptedCommandResult {
  command_id: string;
  status: "accepted";
  match_id: string;
  epoch: number;
  committed_version: number;
  events: SimulationEvent[];
  delta: {
    state_version: number;
    status: SimulationState["status"];
  };
}

export interface RejectedCommandResult {
  command_id: string;
  status: "rejected";
  match_id: string;
  epoch: number;
  committed_version: number;
  error: RtsErrorCode;
  message: string;
  resync: boolean;
}

export type CommandResult = AcceptedCommandResult | RejectedCommandResult;

export interface MatchTransitionResult {
  command_id: string;
  status: "accepted" | "rejected";
  match_id: string;
  epoch: number;
  committed_version: number;
  match_status: SimulationState["status"];
  events?: SimulationEvent[];
  error?: RtsErrorCode;
  message?: string;
  resync?: boolean;
}

export interface CreateMatchRequest {
  matchId?: string;
  actorId: string;
  opponentId?: string;
  mode: MatchMode;
  arenaId: number;
  difficulty?: "easy" | "normal" | "hard";
  seed: number;
}

export interface RtsDomainDependencies {
  store: RtsStore;
  clock?: Clock;
  idFactory?: IdFactory;
}

function lifecycleEvent(
  state: SimulationState,
  type: string,
  atMs: number,
  actorId: string,
  payload: Record<string, unknown> = {},
): SimulationEvent {
  state.nextEventSequence += 1;
  return {
    sequence: state.nextEventSequence,
    type,
    atMs,
    actorId,
    entityId: null,
    payload,
  };
}

function rejected(
  envelope: RtsCommandEnvelope,
  state: SimulationState,
  error: RtsErrorCode,
  message: string,
): RejectedCommandResult {
  return {
    command_id: envelope.command_id,
    status: "rejected",
    match_id: state.matchId,
    epoch: state.epoch,
    committed_version: state.stateVersion,
    error,
    message,
    resync: error === "stale_version" || error === "wrong_epoch",
  };
}

function ledger(
  envelope: RtsCommandEnvelope,
  state: SimulationState,
  result: CommandResult,
  nowMs: number,
): CommandLedgerEntry {
  return {
    commandId: envelope.command_id,
    matchId: state.matchId,
    epoch: envelope.epoch,
    actorId: envelope.actor_id,
    expectedVersion: envelope.expected_version,
    committedVersion: result.committed_version,
    type: envelope.intent.type,
    intent: envelope.intent,
    status: result.status,
    result,
    createdAtMs: nowMs,
  };
}

function errorCode(error: unknown): RtsErrorCode {
  if (error instanceof SimulationError) return error.code;
  return "internal_retryable";
}

export class RtsDomain {
  readonly store: RtsStore;
  private readonly clock: Clock;
  private readonly idFactory: IdFactory;

  constructor(dependencies: RtsDomainDependencies) {
    this.store = dependencies.store;
    this.clock = dependencies.clock ?? systemClock;
    this.idFactory = dependencies.idFactory ?? randomIdFactory;
  }

  async createMatch(request: CreateMatchRequest): Promise<SimulationState> {
    const nowMs = this.clock.now();
    const matchId = request.matchId ?? this.idFactory.next();
    const participants: ParticipantState[] = [
      { actorId: request.actorId, teamId: "team_a", commanderType: "human", result: "pending" },
      request.mode === "solo"
        ? { actorId: request.opponentId ?? `rule:${matchId}`, teamId: "team_b", commanderType: "rule_bot", result: "pending" }
        : { actorId: request.opponentId ?? "", teamId: "team_b", commanderType: "human", result: "pending" },
    ];
    if (!participants[1].actorId) throw new Error("PvP matches require an opponent actor ID");
    const state = createSimulation({
      matchId,
      mode: request.mode,
      status: request.mode === "solo" ? "provisioning" : "pending",
      arenaId: request.arenaId,
      difficulty: request.difficulty,
      seed: request.seed,
      nowMs,
      participants,
    });
    return this.store.create(state);
  }

  async executeCommand(matchId: string, envelope: RtsCommandEnvelope): Promise<CommandResult> {
    const nowMs = this.clock.now();
    try {
      return await this.store.transact(matchId, envelope.command_id, ({ state, priorCommand }) => {
        if (priorCommand) return { value: priorCommand.result as CommandResult };

        let result: CommandResult;
        let events: SimulationEvent[] = [];
        let changed = false;
        if (envelope.epoch !== state.epoch) {
          result = rejected(envelope, state, "wrong_epoch", "command epoch does not match the active match epoch");
        } else if (envelope.expected_version !== state.stateVersion) {
          result = rejected(envelope, state, "stale_version", "state version is stale; fetch a fresh snapshot");
        } else if (!state.participants[envelope.actor_id]) {
          result = rejected(envelope, state, "not_participant", "actor is not a match participant");
        } else {
          let beforeIntent: SimulationState | null = null;
          try {
            const progression = advanceSimulation(state, nowMs);
            if (progression.length > 0) {
              events.push(...progression);
              changed = true;
            }
            if (state.status !== "active") {
              throw new SimulationError("invalid_state", "match is no longer active");
            }
            beforeIntent = structuredClone(state);
            events.push(...applyIntent(state, envelope.actor_id, envelope.intent, nowMs));
            changed = true;
            if (!resourcesInvariant(state)) throw new Error("RTS resource invariant violated");
            state.stateVersion += 1;
            result = {
              command_id: envelope.command_id,
              status: "accepted",
              match_id: state.matchId,
              epoch: state.epoch,
              committed_version: state.stateVersion,
              events,
              delta: { state_version: state.stateVersion, status: state.status },
            };
          } catch (error) {
            if (!(error instanceof SimulationError)) throw error;
            if (beforeIntent) state = beforeIntent;
            if (changed) state.stateVersion += 1;
            result = rejected(envelope, state, errorCode(error), error.message);
          }
        }
        return {
          value: result,
          state: changed ? state : undefined,
          command: ledger(envelope, state, result, nowMs),
          events,
        } satisfies StoreMutation<CommandResult>;
      });
    } catch (error) {
      if (error instanceof MatchNotFoundError) {
        return {
          command_id: envelope.command_id,
          status: "rejected",
          match_id: matchId,
          epoch: envelope.epoch,
          committed_version: envelope.expected_version,
          error: "match_not_found",
          message: "match was not found",
          resync: false,
        };
      }
      throw error;
    }
  }

  async acceptChallenge(
    matchId: string,
    commandId: string,
    actorId: string,
    epoch: number,
    expectedVersion: number,
  ): Promise<MatchTransitionResult> {
    return this.transitionChallenge(matchId, commandId, actorId, epoch, expectedVersion, "accept");
  }

  async declineChallenge(
    matchId: string,
    commandId: string,
    actorId: string,
    epoch: number,
    expectedVersion: number,
  ): Promise<MatchTransitionResult> {
    return this.transitionChallenge(matchId, commandId, actorId, epoch, expectedVersion, "decline");
  }

  async surrender(
    matchId: string,
    commandId: string,
    actorId: string,
    epoch: number,
    expectedVersion: number,
  ): Promise<CommandResult> {
    return this.executeCommand(matchId, {
      command_id: commandId,
      actor_id: actorId,
      epoch,
      expected_version: expectedVersion,
      intent: { type: "surrender" },
    });
  }

  async snapshot(matchId: string): Promise<SimulationState | null> {
    try {
      return await this.store.transact(matchId, null, ({ state }) => {
        const events = advanceSimulation(state, this.clock.now());
        if (events.length > 0) state.stateVersion += 1;
        return {
          value: publicSnapshot(state),
          state: events.length > 0 ? state : undefined,
          events,
        };
      });
    } catch (error) {
      if (error instanceof MatchNotFoundError) return null;
      throw error;
    }
  }

  private async transitionChallenge(
    matchId: string,
    commandId: string,
    actorId: string,
    epoch: number,
    expectedVersion: number,
    action: "accept" | "decline",
  ): Promise<MatchTransitionResult> {
    const nowMs = this.clock.now();
    try {
      return await this.store.transact(matchId, commandId, ({ state, priorCommand }) => {
        if (priorCommand) return { value: priorCommand.result as MatchTransitionResult };
        const reject = (code: RtsErrorCode, message: string): StoreMutation<MatchTransitionResult> => {
          const result: MatchTransitionResult = {
            command_id: commandId, status: "rejected", match_id: state.matchId,
            epoch: state.epoch, committed_version: state.stateVersion,
            match_status: state.status, error: code, message,
            resync: code === "wrong_epoch" || code === "stale_version",
          };
          return {
            value: result,
            command: {
              commandId, matchId, epoch, actorId, expectedVersion,
              committedVersion: state.stateVersion, type: `lifecycle_${action}`,
              intent: { action }, status: "rejected", result, createdAtMs: nowMs,
            },
          };
        };
        if (epoch !== state.epoch) return reject("wrong_epoch", "challenge epoch does not match");
        if (expectedVersion !== state.stateVersion) return reject("stale_version", "challenge version is stale");
        const participant = state.participants[actorId];
        if (!participant) return reject("not_participant", "actor is not a challenge participant");
        if (participant.teamId !== "team_b") return reject("not_owner", "only the challenged participant may resolve the challenge");
        if (state.status !== "pending") return reject("invalid_state", "challenge is no longer pending");

        let events: SimulationEvent[];
        if (action === "accept") {
          events = activateSimulation(state, nowMs);
        } else {
          state.status = "aborted";
          state.finishedAtMs = nowMs;
          state.finishReason = "challenge_declined";
          events = [lifecycleEvent(state, "challenge_declined", nowMs, actorId)];
        }
        state.stateVersion += 1;
        const result: MatchTransitionResult = {
          command_id: commandId, status: "accepted", match_id: state.matchId,
          epoch: state.epoch, committed_version: state.stateVersion,
          match_status: state.status, events,
        };
        const command: CommandLedgerEntry = {
          commandId, matchId, epoch, actorId, expectedVersion,
          committedVersion: state.stateVersion, type: `lifecycle_${action}`,
          intent: { action }, status: "accepted", result, createdAtMs: nowMs,
        };
        return { value: result, state, command, events };
      });
    } catch (error) {
      if (error instanceof MatchNotFoundError) {
        return {
          command_id: commandId, status: "rejected", match_id: matchId,
          epoch, committed_version: expectedVersion, match_status: "aborted",
          error: "match_not_found", message: "match was not found", resync: false,
        };
      }
      throw error;
    }
  }
}
