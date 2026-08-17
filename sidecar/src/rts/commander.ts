import type { CommandResult, RtsDomain } from "./domain.ts";
import type { RtsIntent, SimulationState, TeamId } from "./simulation.ts";
import type { BoundedCommanderPreferences } from "./strategy-plan.ts";
import { randomIdFactory, type IdFactory } from "./testing.ts";

export interface CommanderContext {
  matchId: string;
  actorId: string;
  teamId: TeamId;
  snapshot: Readonly<SimulationState>;
}

export interface CommanderDecision {
  intent: RtsIntent;
  reason: string;
}

export interface CommanderPolicy {
  readonly kind: "human" | "rule_bot" | "soul_agent";
  decide(context: CommanderContext): CommanderDecision | null | Promise<CommanderDecision | null>;
}

/** Supplies rare, bounded strategic preferences; never executable intents. */
export interface CommanderPreferenceSource {
  preferences(context: CommanderContext): Promise<BoundedCommanderPreferences | null>;
}

/** A deterministic policy that can consume validated strategic preferences. */
export interface StrategicTacticalPolicy extends CommanderPolicy {
  decideWithPreferences(
    context: CommanderContext,
    preferences: BoundedCommanderPreferences,
  ): CommanderDecision | null | Promise<CommanderDecision | null>;
}

/**
 * Keeps the model outside the tactical loop. Any unavailable/invalid plan or
 * tactical-policy failure falls through to the deterministic rule bot in the
 * same turn, so model latency and failures never block simulation progress.
 */
export class SoulAgentCommanderPolicy implements CommanderPolicy {
  readonly kind = "soul_agent" as const;

  constructor(
    private readonly source: CommanderPreferenceSource,
    private readonly tactical: StrategicTacticalPolicy,
    private readonly fallback: CommanderPolicy,
  ) {}

  async decide(context: CommanderContext): Promise<CommanderDecision | null> {
    let preferences: BoundedCommanderPreferences | null = null;
    try {
      preferences = await this.source.preferences(context);
    } catch {
      return this.fallback.decide(context);
    }
    if (!preferences) return this.fallback.decide(context);
    try {
      return await this.tactical.decideWithPreferences(context, preferences)
        ?? await this.fallback.decide(context);
    } catch {
      return this.fallback.decide(context);
    }
  }
}

export class HumanCommanderPolicy implements CommanderPolicy {
  readonly kind = "human" as const;

  decide(): null {
    // Human intents arrive through the same command envelope; this no-op
    // policy exists so all commander types share one interface.
    return null;
  }
}

export async function runCommanderTurn(
  domain: RtsDomain,
  policy: CommanderPolicy,
  matchId: string,
  actorId: string,
  idFactory: IdFactory = randomIdFactory,
): Promise<CommandResult | null> {
  const snapshot = await domain.snapshot(matchId);
  if (!snapshot || snapshot.status !== "active") return null;
  const participant = snapshot.participants[actorId];
  if (!participant) return null;
  const decision = await policy.decide({
    matchId,
    actorId,
    teamId: participant.teamId,
    snapshot,
  });
  if (!decision) return null;
  return domain.executeCommand(matchId, {
    command_id: idFactory.next(),
    epoch: snapshot.epoch,
    actor_id: actorId,
    expected_version: snapshot.stateVersion,
    intent: decision.intent,
  });
}
