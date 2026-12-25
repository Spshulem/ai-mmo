// Pause-when-empty: the adapters report human login/logout, we keep an in-memory
// count, and the reflection cron skips work when nobody is online. Inbound routes
// still run if hit (a player must be online to /say to a soul anyway).

import { Hono } from "hono";

let onlinePlayerCount = 0;

export function recordPlayerLogin(): number {
  onlinePlayerCount += 1;
  return onlinePlayerCount;
}

export function recordPlayerLogout(): number {
  onlinePlayerCount = Math.max(0, onlinePlayerCount - 1);
  return onlinePlayerCount;
}

export function onlinePlayers(): number {
  return onlinePlayerCount;
}

export function isWorldEmpty(): boolean {
  return onlinePlayerCount === 0;
}

export const worldPresenceRoute = new Hono();
worldPresenceRoute.post("/login", (c) => c.json({ online: recordPlayerLogin() }));
worldPresenceRoute.post("/logout", (c) => c.json({ online: recordPlayerLogout() }));
worldPresenceRoute.get("/", (c) => c.json({ online: onlinePlayers() }));
