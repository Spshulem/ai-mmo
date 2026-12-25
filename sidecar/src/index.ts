import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
if (process.env.AI_MMO_DAILY_MODEL_BUDGET_USD === "60.00") {
  process.env.AI_MMO_DAILY_MODEL_BUDGET_USD = "95.00";
}
import { env } from "./env.ts";
import { createSidecarAuthMiddleware } from "./security.ts";
import { healthRoute } from "./routes/health.ts";
import { npcSayRoute } from "./routes/npc-say.ts";
import { npcDmRoute } from "./routes/npc-dm.ts";
import { npcTalkRoute } from "./routes/npc-talk.ts";
import { soulInteractionRoute } from "./routes/soul-interaction.ts";
import { reflectRoute, runReflection } from "./routes/reflect.ts";
import { soulObserveRoute } from "./routes/soul-observe.ts";
import { soulDecideRoute } from "./routes/soul-decide.ts";
import { soulCheckinRoute } from "./routes/soul-checkin.ts";
import { soulEmotesRoute } from "./routes/soul-emotes.ts";
import { soulProgramRoute } from "./routes/soul-program.ts";
import { npcTradeRoute } from "./routes/npc-trade.ts";
import { worldEventRoute } from "./routes/world-event.ts";
import { playerbotRoute } from "./routes/playerbot.ts";
import { economyRoute } from "./routes/economy.ts";
import { rtsV2Route } from "./routes/rts-v2.ts";
import { rtsAdapterRoute } from "./routes/rts-adapter.ts";
import { rtsRuntimeRoute } from "./routes/rts-runtime.ts";
import { rtsOpsRoute } from "./routes/rts-ops.ts";
import { inspectorRoute } from "./routes/inspector.ts";
import { populationRoute } from "./routes/population.ts";
import { createLivingWorldRoute } from "./routes/living-world.ts";
import { drainSoulActivity } from "./activity.ts";
import { pool } from "./db.ts";
import { ModelBudgetExceededError } from "./model-budget.ts";
import {startMeetingChoiceWorker} from './living-world/meeting-choice-worker.ts';
import {createAuthorityRoute} from './soul-runtime/authority-route.ts';
import {createContinuousLifeRoute,startContinuousLifeWorker} from './soul-runtime/continuous-life-route.ts';

const app = new Hono();

app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (c.req.path === "/inspector" || c.req.path.startsWith("/inspector/")) {
    c.header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  }
});
app.use("*", bodyLimit({
  maxSize: 256 * 1024,
  onError: (c) => c.json({ error: "payload_too_large" }, 413),
}));
app.use("*", createSidecarAuthMiddleware(env.SIDECAR_INTERNAL_TOKEN));

app.route("/healthz", healthRoute);
app.route("/inspector", inspectorRoute);
app.route("/population", populationRoute);
app.route("/living-world", createLivingWorldRoute(pool, env.LIVING_WORLD));
app.route("/npc/say", npcSayRoute);
app.route("/npc/dm", npcDmRoute);
app.route("/npc/talk", npcTalkRoute);
app.route("/soul/interaction", soulInteractionRoute);
app.route("/soul/observe", soulObserveRoute);
app.route("/soul/decide", soulDecideRoute);
app.route("/soul/checkin", soulCheckinRoute);
app.route("/soul/emotes", soulEmotesRoute);
app.route("/soul/program", soulProgramRoute);
app.route("/npc/trade", npcTradeRoute);
app.route("/world/event", worldEventRoute);
app.route("/playerbot", playerbotRoute);
app.route("/soul/authority", createAuthorityRoute());
app.route("/soul/life", createContinuousLifeRoute());
app.route("/economy", economyRoute);
// Specific runtime identities must be mounted before the general v2 route;
// they use a separate runtime token and must not pass through two auth layers.
// The process-level gate is the production kill switch: when it is off, none
// of the mutation/runtime adapters are reachable. Operator inspection remains
// available for draining and recovery of persisted matches.
if (process.env.RTS_V2_ENABLED === "1") {
  app.route("/rts/v2/adapter", rtsAdapterRoute);
  app.route("/rts/v2/runtime", rtsRuntimeRoute);
  app.route("/rts/v2", rtsV2Route);
}
app.route("/rts/ops", rtsOpsRoute);
app.route("/reflect", reflectRoute);

// Pause-when-empty: Eluna posts login/logout events to /world/players, we
// keep an in-memory count, and skip the reflection cron when zero players
// are online. The npc/talk and other inbound routes still run if hit (a
// player must be online to /say to a soul anyway), so we don't gate those.
import { Hono as Hono2 } from "hono";
const playersRoute = new Hono2();
let onlinePlayerCount = 0;
playersRoute.post("/login", async (c) => {
  onlinePlayerCount += 1;
  return c.json({ online: onlinePlayerCount });
});
playersRoute.post("/logout", async (c) => {
  onlinePlayerCount = Math.max(0, onlinePlayerCount - 1);
  return c.json({ online: onlinePlayerCount });
});
playersRoute.get("/", async (c) => c.json({ online: onlinePlayerCount }));
app.route("/world/players", playersRoute);

export function isWorldEmpty(): boolean {
  return onlinePlayerCount === 0;
}

// Reflection cron — every 10 minutes runs reflection on any (player, soul)
// pair with new memory since the last insight update. The MAX_PAIRS cap
// keeps a single tick from running away if a lot of conversations stacked
// up. Skipped entirely when no players are online.
const REFLECTION_INTERVAL_MS = 10 * 60 * 1000;
const ACTIVITY_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_RETENTION_DAYS = Number(process.env.SOUL_ACTIVITY_RETENTION_DAYS ?? 30);
setInterval(() => {
  if (isWorldEmpty()) return;
  runReflection({ max_pairs: 50 })
    .then((r) => {
      if (r.pairs_updated > 0 || r.pairs_skipped > 0) {
        console.log(
          `[reflect] cron: ${r.pairs_updated} updated, ${r.pairs_skipped} skipped, ` +
            `${r.total_tokens_in}+${r.total_tokens_out} tokens, ${r.duration_ms}ms`,
        );
      }
    })
    .catch((err) => console.error("[reflect] cron failed:", err));
}, REFLECTION_INTERVAL_MS);

async function purgeExpiredActivity() {
  const removed = await drainSoulActivity(pool(), ACTIVITY_RETENTION_DAYS);
  if (removed > 0) console.log(`[activity] purged ${removed} expired rows`);
}
purgeExpiredActivity().catch(() => undefined);
setInterval(() => purgeExpiredActivity().catch(() => undefined), ACTIVITY_PURGE_INTERVAL_MS);
startMeetingChoiceWorker(pool,env.LIVING_WORLD);
startContinuousLifeWorker(pool);

app.onError((err, c) => {
  if (err instanceof ModelBudgetExceededError) {
    return c.json({
      error: err.code,
      message: "The UTC-day model budget is exhausted; deterministic Playerbot behavior remains active.",
      daily_budget_usd: err.dailyBudgetUsd,
    }, 429);
  }
  console.error("[sidecar] error:", err);
  return c.json(
    { error: "internal_error", message: "internal server error" },
    500,
  );
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

console.log(
  `[sidecar] listening on :${env.PORT}  chatter=${env.MODEL_CHATTER}  dm=${env.MODEL_DM}`,
);

export default {
  port: env.PORT,
  fetch: app.fetch,
};
