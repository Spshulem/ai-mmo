import { timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { pool } from "../db.ts";
import { RtsDomain, type CommandResult, type MatchTransitionResult, type RtsErrorCode } from "../rts/domain.ts";
import { MysqlRtsStore, type RtsStore } from "../rts/store.ts";
import { randomIdFactory, systemClock, type Clock, type IdFactory } from "../rts/testing.ts";

type Variables = { requestId: string };
type RtsContext = Context<{ Variables: Variables }, string, Record<string, unknown>>;

const UuidSchema = z.string().uuid();
const ActorSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/);
const EntityIdsSchema = z.array(z.string().min(1).max(128)).min(1).max(50)
  .refine((ids) => new Set(ids).size === ids.length, "entity ids must be unique");

const IntentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign_workers"), worker_ids: EntityIdsSchema, resource_node_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("move"), entity_ids: EntityIdsSchema, x: z.number().finite(), y: z.number().finite() }).strict(),
  z.object({ type: z.literal("attack"), entity_ids: EntityIdsSchema, target_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("stop"), entity_ids: EntityIdsSchema }).strict(),
  z.object({
    type: z.literal("build"), worker_id: z.string().min(1).max(128),
    building_type: z.enum(["town_hall", "barracks", "lumber_mill", "tower", "shrine"]),
    x: z.number().finite(), y: z.number().finite(),
  }).strict(),
  z.object({ type: z.literal("train"), building_id: z.string().min(1).max(128), unit_type: z.enum(["worker", "grunt", "archer", "catapult"]) }).strict(),
  z.object({ type: z.literal("upgrade"), building_id: z.string().min(1).max(128), upgrade_type: z.enum(["attack", "armor", "gathering", "capacity", "tower"]) }).strict(),
  z.object({ type: z.literal("cancel"), queue_id: z.string().min(1).max(128) }).strict(),
  z.object({ type: z.literal("set_group"), entity_ids: EntityIdsSchema, group: z.number().int().min(1).max(10) }).strict(),
  z.object({ type: z.literal("surrender") }).strict(),
]);

const CommandSchema = z.object({
  command_id: UuidSchema,
  epoch: z.number().int().positive(),
  actor_id: ActorSchema,
  expected_version: z.number().int().nonnegative(),
  intent: IntentSchema,
}).strict();

const SoloSchema = z.object({
  arena_id: z.number().int().min(1).max(3).default(1),
  difficulty: z.enum(["easy", "normal", "hard"]).default("normal"),
  seed: z.number().int().nonnegative().max(0xffff_ffff).optional(),
}).strict();

const ChallengeSchema = SoloSchema.extend({ opponent_id: ActorSchema }).strict();
const TransitionSchema = z.object({
  epoch: z.number().int().positive(),
  expected_version: z.number().int().nonnegative(),
}).strict();

class FixedWindowRateLimiter {
  private readonly windows = new Map<string, { startedAt: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: Clock,
  ) {}

  allow(key: string): boolean {
    const now = this.clock.now();
    const current = this.windows.get(key);
    if (!current || now - current.startedAt >= this.windowMs) {
      this.windows.set(key, { startedAt: now, count: 1 });
      return true;
    }
    current.count += 1;
    return current.count <= this.limit;
  }
}

function sameToken(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function httpStatus(error: RtsErrorCode | undefined): 400 | 401 | 404 | 409 | 429 | 503 {
  switch (error) {
    case "unauthorized": return 401;
    case "rate_limited": return 429;
    case "match_not_found": return 404;
    case "wrong_epoch":
    case "stale_version": return 409;
    case "internal_retryable": return 503;
    default: return 400;
  }
}

function seedFromUuid(uuid: string): number {
  return Number.parseInt(uuid.replaceAll("-", "").slice(0, 8), 16) >>> 0;
}

export interface RtsV2RouteDependencies {
  store: RtsStore;
  token?: string;
  clock?: Clock;
  idFactory?: IdFactory;
  rateLimit?: number;
  maxBodyBytes?: number;
}

export function createRtsV2Route(dependencies: RtsV2RouteDependencies): Hono<{ Variables: Variables }> {
  const clock = dependencies.clock ?? systemClock;
  const idFactory = dependencies.idFactory ?? randomIdFactory;
  const domain = new RtsDomain({ store: dependencies.store, clock, idFactory });
  const expectedToken = dependencies.token ?? process.env.RTS_INTERNAL_TOKEN ?? "";
  const limiter = new FixedWindowRateLimiter(dependencies.rateLimit ?? 120, 60_000, clock);
  const maxBodyBytes = dependencies.maxBodyBytes ?? 32 * 1024;
  const route = new Hono<{ Variables: Variables }>();

  route.use("*", async (c, next) => {
    const inboundRequestId = UuidSchema.safeParse(c.req.header("x-request-id"));
    const requestId = inboundRequestId.success ? inboundRequestId.data : idFactory.next();
    c.set("requestId", requestId);
    c.header("x-request-id", requestId);
    const supplied = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const matchId = c.req.param("id") ?? null;
    if (!expectedToken || !sameToken(supplied, expectedToken)) {
      return c.json({
        request_id: requestId, match_id: matchId, epoch: null,
        state_version: null, error: "unauthorized", message: "valid internal bearer token required",
      }, 401);
    }
    // The bearer token is the authenticated caller for this internal API. Keying
    // only by the actor header would let one caller evade the limit by rotating a
    // freely supplied actor id.
    if (!limiter.allow("authenticated-rts-runtime")) {
      return c.json({
        request_id: requestId, match_id: matchId, epoch: null,
        state_version: null, error: "rate_limited", message: "RTS request rate exceeded",
      }, 429);
    }
    await next();
  });

  const parseBody = async <Schema extends z.ZodTypeAny>(c: RtsContext, schema: Schema): Promise<z.output<Schema> | Response> => {
    const contentType = (c.req.header("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/json" && !contentType?.endsWith("+json")) {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
        epoch: null, state_version: null, error: "invalid_target",
        message: "request content type must be application/json",
      }, 415);
    }
    const declaredLength = Number(c.req.header("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
        epoch: null, state_version: null, error: "invalid_target",
        message: "request body exceeds the RTS v2 size limit",
      }, 413);
    }
    let body: unknown;
    try {
      const rawBody = await c.req.text();
      if (Buffer.byteLength(rawBody, "utf8") > maxBodyBytes) {
        return c.json({
          request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
          epoch: null, state_version: null, error: "invalid_target",
          message: "request body exceeds the RTS v2 size limit",
        }, 413);
      }
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
        epoch: null, state_version: null, error: "invalid_target",
        message: "request body must be valid JSON",
      }, 400);
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
        epoch: null, state_version: null, error: "invalid_target",
        message: "request body does not match the RTS v2 contract",
      }, 400);
    }
    return parsed.data;
  };

  const actor = (c: RtsContext): string | null => {
    const parsed = ActorSchema.safeParse(c.req.header("x-rts-actor-id"));
    return parsed.success ? parsed.data : null;
  };

  const idempotencyKey = (c: RtsContext): string | null => {
    const parsed = UuidSchema.safeParse(c.req.header("idempotency-key"));
    return parsed.success ? parsed.data : null;
  };

  route.post("/matches/solo", async (c) => {
    const body = await parseBody(c, SoloSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const matchId = idempotencyKey(c);
    if (!actorId || !matchId) return c.json({
      request_id: c.get("requestId"), match_id: matchId, epoch: null,
      state_version: null, error: "unauthorized",
      message: "x-rts-actor-id and UUID idempotency-key headers are required",
    }, 401);
    const state = await domain.createMatch({
      matchId, actorId, mode: "solo", arenaId: body.arena_id,
      difficulty: body.difficulty, seed: body.seed ?? seedFromUuid(matchId),
    });
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status, snapshot: state,
    }, 201);
  });

  route.post("/matches/challenge", async (c) => {
    const body = await parseBody(c, ChallengeSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const matchId = idempotencyKey(c);
    if (!actorId || !matchId) return c.json({
      request_id: c.get("requestId"), match_id: matchId, epoch: null,
      state_version: null, error: "unauthorized",
      message: "x-rts-actor-id and UUID idempotency-key headers are required",
    }, 401);
    const state = await domain.createMatch({
      matchId, actorId, opponentId: body.opponent_id, mode: "pvp",
      arenaId: body.arena_id, difficulty: body.difficulty,
      seed: body.seed ?? seedFromUuid(matchId),
    });
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion, status: state.status,
    }, 201);
  });

  const transitionResponse = (c: RtsContext, result: MatchTransitionResult) => {
    const body = {
      ...result, request_id: c.get("requestId"),
      state_version: result.committed_version,
    };
    return result.status === "accepted" ? c.json(body) : c.json(body, httpStatus(result.error));
  };

  route.post("/matches/:id/accept", async (c) => {
    const body = await parseBody(c, TransitionSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const commandId = idempotencyKey(c);
    if (!actorId || !commandId) return c.json({
      request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: body.epoch,
      state_version: body.expected_version, error: "unauthorized",
      message: "actor and idempotency headers are required",
    }, 401);
    return transitionResponse(c, await domain.acceptChallenge(c.req.param("id"), commandId, actorId, body.epoch, body.expected_version));
  });

  route.post("/matches/:id/decline", async (c) => {
    const body = await parseBody(c, TransitionSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const commandId = idempotencyKey(c);
    if (!actorId || !commandId) return c.json({
      request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: body.epoch,
      state_version: body.expected_version, error: "unauthorized",
      message: "actor and idempotency headers are required",
    }, 401);
    return transitionResponse(c, await domain.declineChallenge(c.req.param("id"), commandId, actorId, body.epoch, body.expected_version));
  });

  const commandResponse = (c: RtsContext, result: CommandResult) => {
    const body = {
      ...result, request_id: c.get("requestId"),
      state_version: result.committed_version,
    };
    return result.status === "accepted" ? c.json(body) : c.json(body, httpStatus(result.error));
  };

  route.post("/matches/:id/surrender", async (c) => {
    const body = await parseBody(c, TransitionSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const commandId = idempotencyKey(c);
    if (!actorId || !commandId) return c.json({
      request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: body.epoch,
      state_version: body.expected_version, error: "unauthorized",
      message: "actor and idempotency headers are required",
    }, 401);
    return commandResponse(c, await domain.surrender(c.req.param("id"), commandId, actorId, body.epoch, body.expected_version));
  });

  route.post("/matches/:id/commands", async (c) => {
    const body = await parseBody(c, CommandSchema);
    if (body instanceof Response) return body;
    const actorId = actor(c);
    const headerCommand = idempotencyKey(c);
    if (!actorId || actorId !== body.actor_id || !headerCommand || headerCommand !== body.command_id) {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: body.epoch,
        state_version: body.expected_version, error: "unauthorized",
        message: "authenticated actor and idempotency key must match the command envelope",
      }, 401);
    }
    return commandResponse(c, await domain.executeCommand(c.req.param("id"), body));
  });

  route.get("/matches/:id/snapshot", async (c) => {
    const afterRaw = c.req.query("after_version");
    const afterVersion = afterRaw === undefined ? null : Number(afterRaw);
    if (afterVersion !== null && (!Number.isSafeInteger(afterVersion) || afterVersion < 0)) {
      return c.json({
        request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: null,
        state_version: null, error: "invalid_target", message: "after_version must be a non-negative integer",
      }, 400);
    }
    const state = await domain.snapshot(c.req.param("id"));
    if (!state) return c.json({
      request_id: c.get("requestId"), match_id: c.req.param("id"), epoch: null,
      state_version: null, error: "match_not_found", message: "match was not found",
    }, 404);
    return c.json({
      request_id: c.get("requestId"), match_id: state.matchId, epoch: state.epoch,
      state_version: state.stateVersion,
      unchanged: afterVersion !== null && afterVersion === state.stateVersion,
      snapshot: afterVersion !== null && afterVersion === state.stateVersion ? null : state,
    });
  });

  route.onError((error, c) => {
    console.error("[rts-v2] internal request failure", {
      request_id: c.get("requestId"),
      error: error instanceof Error ? error.name : "unknown",
    });
    return c.json({
      request_id: c.get("requestId"), match_id: c.req.param("id") ?? null,
      epoch: null, state_version: null, error: "internal_retryable",
      message: "RTS service is temporarily unavailable",
    }, 503);
  });

  return route;
}

export const rtsV2Route = createRtsV2Route({
  store: new MysqlRtsStore(pool),
});
