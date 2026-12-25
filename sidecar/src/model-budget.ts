import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "./db.ts";
import { estimatedModelCostUsd } from "./model-usage.ts";

export type ModelBudgetClass = "background" | "interactive";

export class ModelBudgetExceededError extends Error {
  readonly code = "daily_model_budget_exhausted";
  constructor(public readonly dailyBudgetUsd: number, public readonly admissionLimitUsd = dailyBudgetUsd) {
    super(admissionLimitUsd < dailyBudgetUsd
      ? `background model allowance exhausted ($${admissionLimitUsd.toFixed(2)} of $${dailyBudgetUsd.toFixed(2)} UTC-day; interactive reserve protected)`
      : `daily model budget exhausted ($${dailyBudgetUsd.toFixed(2)} UTC-day)`);
  }
}

interface BudgetRow extends RowDataPacket {
  budget_usd: number | string;
  reserved_usd: number | string;
  spent_usd: number | string;
  calls_completed: number | string;
  input_tokens: number | string;
  output_tokens: number | string;
}

interface BudgetDayRow extends RowDataPacket {
  budget_day: string;
}

export interface ModelBudgetSnapshot {
  budget_usd: number;
  reserved_usd: number;
  spent_usd: number;
  remaining_usd: number;
  interactive_reserve_usd: number;
  background_remaining_usd: number;
  calls_completed: number;
  input_tokens: number;
  output_tokens: number;
  day_utc: string;
}

export function configuredInteractiveModelReserveFraction(): number {
  const value = Number(process.env.AI_MMO_INTERACTIVE_MODEL_RESERVE_FRACTION ?? "0.10");
  if (!Number.isFinite(value) || value < 0 || value > 0.5) {
    throw new Error("AI_MMO_INTERACTIVE_MODEL_RESERVE_FRACTION must be between 0 and 0.5");
  }
  return value;
}

export function modelBudgetAdmissionLimit(dailyBudgetUsd: number, budgetClass: ModelBudgetClass): number {
  const fraction = configuredInteractiveModelReserveFraction();
  return budgetClass === "interactive" ? dailyBudgetUsd
    : Math.round(dailyBudgetUsd * (1 - fraction) * 1_000_000) / 1_000_000;
}

export function configuredDailyModelBudgetUsd(dayUtc = new Date().toISOString().slice(0, 10)): number {
  // A dated trial allowance expires without a restart or a scheduled rollback.
  // Keep the normal daily cap unchanged. Reservations use the database UTC day.
  const overrideDay = process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_UTC_DAY;
  const override = process.env.AI_MMO_MODEL_BUDGET_OVERRIDE_USD;
  if (Boolean(overrideDay) !== Boolean(override) || (overrideDay &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(overrideDay) ||
       !Number.isFinite(Date.parse(overrideDay)) || new Date(overrideDay).toISOString().slice(0, 10) !== overrideDay))) {
    throw new Error("model budget override requires a valid UTC day and amount");
  }
  if (override && (!Number.isFinite(Number(override)) || Number(override) < 0.01 || Number(override) > 100)) {
    throw new Error("model budget override must be between 0.01 and 100");
  }
  const value = Number(overrideDay === dayUtc ? override : process.env.AI_MMO_DAILY_MODEL_BUDGET_USD ?? "0.95");
  if (!Number.isFinite(value) || value < 0.01 || value > 100) {
    throw new Error("AI_MMO_DAILY_MODEL_BUDGET_USD must be between 0.01 and 100");
  }
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function conservativePromptTokens(system: string, user: string, additionalInput?: unknown): number {
  // A tokenizer cannot emit more tokens than the UTF-8 bytes supplied to it.
  // Reserving the complete serialized request envelope, including the actual
  // structured-output schema, gives us an input-token upper bound rather than
  // a language-dependent characters/token estimate.
  const envelope = JSON.stringify({
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    additional_input: additionalInput ?? null,
  });
  return new TextEncoder().encode(envelope).byteLength;
}

export interface ModelBudgetReservation {
  reservedUsd: number;
  dailyBudgetUsd: number;
  budgetDay: string;
}

export async function reserveModelBudget(
  model: string,
  estimatedInputTokens: number,
  maximumOutputTokens: number,
  budgetClass: ModelBudgetClass = "background",
  db: Pick<Pool, "execute"> = pool(),
): Promise<ModelBudgetReservation> {
  const reservedUsd = estimatedModelCostUsd(model, estimatedInputTokens, maximumOutputTokens);
  if (reservedUsd == null) throw new Error(`model has no configured price: ${model}`);
  const [dayRows] = await db.execute<BudgetDayRow[]>(
    `SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS budget_day`,
  );
  const budgetDay = dayRows[0]?.budget_day;
  if (!budgetDay) throw new Error("failed to resolve model budget UTC day");
  const dailyBudgetUsd = configuredDailyModelBudgetUsd(budgetDay);
  const admissionLimitUsd = modelBudgetAdmissionLimit(dailyBudgetUsd, budgetClass);
  await db.execute(
    `INSERT INTO model_budget_daily (budget_day, budget_usd)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE budget_usd=VALUES(budget_usd)`,
    [budgetDay, dailyBudgetUsd],
  );
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE model_budget_daily
     SET reserved_usd=reserved_usd+?
     WHERE budget_day=? AND spent_usd+reserved_usd+? <= budget_usd
       AND spent_usd+reserved_usd+? <= ?`,
    [reservedUsd, budgetDay, reservedUsd, reservedUsd, admissionLimitUsd],
  );
  if (result.affectedRows !== 1) throw new ModelBudgetExceededError(dailyBudgetUsd, admissionLimitUsd);
  return { reservedUsd, dailyBudgetUsd, budgetDay };
}

export async function settleModelBudget(
  reservation: ModelBudgetReservation,
  model: string,
  inputTokens: number | undefined,
  outputTokens: number | undefined,
): Promise<void> {
  const input = Math.max(0, Math.trunc(inputTokens ?? 0));
  const output = Math.max(0, Math.trunc(outputTokens ?? 0));
  const pricedUsd = estimatedModelCostUsd(model, input, output);
  if (pricedUsd == null) throw new Error(`model has no configured price: ${model}`);
  // Provider responses are billable even if an SDK/provider regression omits
  // usage metadata. In that case settle the full conservative reservation;
  // treating missing usage as zero would silently defeat the daily hard cap.
  const usageAvailable = inputTokens != null && outputTokens != null;
  const actualUsd = usageAvailable ? pricedUsd : reservation.reservedUsd;
  const [result] = await pool().execute<ResultSetHeader>(
    `UPDATE model_budget_daily
     SET reserved_usd=GREATEST(0, reserved_usd-?), spent_usd=spent_usd+?,
         calls_completed=calls_completed+1, input_tokens=input_tokens+?, output_tokens=output_tokens+?
     WHERE budget_day=?
       AND spent_usd + reserved_usd - ? + ? <= budget_usd`,
    [reservation.reservedUsd, actualUsd, input, output, reservation.budgetDay,
      reservation.reservedUsd, actualUsd],
  );
  if (result.affectedRows !== 1) {
    // A provider/accounting change must fail closed. Consume the day's entire
    // remaining capacity so no later request can race past the hard ceiling.
    await pool().execute(
      `UPDATE model_budget_daily
       SET reserved_usd=GREATEST(reserved_usd, budget_usd-spent_usd)
       WHERE budget_day=?`,
      [reservation.budgetDay],
    );
    throw new Error("actual model usage exceeded its reserved daily-budget capacity");
  }
}

export async function releaseModelBudget(reservation: ModelBudgetReservation): Promise<void> {
  await pool().execute(
    `UPDATE model_budget_daily SET reserved_usd=GREATEST(0, reserved_usd-?)
     WHERE budget_day=?`,
    [reservation.reservedUsd, reservation.budgetDay],
  );
}

export async function currentModelBudget(): Promise<ModelBudgetSnapshot> {
  const budget = configuredDailyModelBudgetUsd();
  const [rows] = await pool().execute<BudgetRow[]>(
    `SELECT budget_usd, reserved_usd, spent_usd, calls_completed, input_tokens, output_tokens
     FROM model_budget_daily WHERE budget_day=UTC_DATE() LIMIT 1`,
  );
  const row = rows[0];
  const spent = Number(row?.spent_usd ?? 0);
  const reserved = Number(row?.reserved_usd ?? 0);
  const configured = Number(row?.budget_usd ?? budget);
  const backgroundLimit = modelBudgetAdmissionLimit(configured, "background");
  return {
    budget_usd: configured,
    reserved_usd: reserved,
    spent_usd: spent,
    remaining_usd: Math.max(0, configured - spent - reserved),
    interactive_reserve_usd: Math.round((configured - backgroundLimit) * 1_000_000) / 1_000_000,
    background_remaining_usd: Math.max(0, backgroundLimit - spent - reserved),
    calls_completed: Number(row?.calls_completed ?? 0),
    input_tokens: Number(row?.input_tokens ?? 0),
    output_tokens: Number(row?.output_tokens ?? 0),
    day_utc: new Date().toISOString().slice(0, 10),
  };
}
