// ALE CreateLuaEvent timers for ported 3.3.5 scripts. A Lua timer created at
// script load fires at delay, 2 x delay, ... (repeating) or once at delay; the
// sidecar anchors them to the engine boot (adapter.hello with a new boot_id) and
// checks them on each world.snapshot. After a sidecar restart mid-boot the
// first snapshot is the anchor.

import type { AdapterContext } from "./runtime.ts";

interface TimerState {
  boot: string | null;
  anchor: number | null;
  /** Timer name -> runs already made (repeating) or 1 (one-shot done). */
  runs: Map<string, number>;
}

function state(ctx: AdapterContext, key: string): TimerState {
  return ctx.state(`boot-timers:${key}`, () => ({ boot: null, anchor: null, runs: new Map() }));
}

/** adapter.hello: a new boot restarts every timer of `key` (the engine's hello refresh keeps them). */
export function bootTimersHello(ctx: AdapterContext, key: string, bootId: string | undefined): void {
  const s = state(ctx, key);
  if (s.anchor !== null && (bootId === undefined || bootId === s.boot)) return;
  s.boot = bootId ?? null;
  s.anchor = ctx.now();
  s.runs.clear();
}

/**
 * How many times the timer `name` (CreateLuaEvent(fn, delayMs, repeats)) has come due since the last call;
 * repeats 0 = forever, 1 = once.
 */
export function dueRuns(ctx: AdapterContext, key: string, name: string, delayMs: number, repeats: 0 | 1): number {
  const s = state(ctx, key);
  if (s.anchor === null) s.anchor = ctx.now();
  const elapsed = Math.floor((ctx.now() - s.anchor) / delayMs);
  const total = repeats === 1 ? Math.min(elapsed, 1) : elapsed;
  const done = s.runs.get(name) ?? 0;
  if (total <= done) return 0;
  s.runs.set(name, total);
  return total - done;
}
