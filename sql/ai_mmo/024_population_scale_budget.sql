-- Durable hard-stop accounting for the 1,000-soul population tier.
-- Reservations are atomic so concurrent sidecar requests cannot race past the
-- configured UTC-day model budget.

USE ai_mmo;

CREATE TABLE IF NOT EXISTS model_budget_daily (
  budget_day       DATE NOT NULL,
  budget_usd       DECIMAL(10,6) NOT NULL,
  reserved_usd     DECIMAL(10,6) NOT NULL DEFAULT 0,
  spent_usd        DECIMAL(10,6) NOT NULL DEFAULT 0,
  calls_completed  INT UNSIGNED NOT NULL DEFAULT 0,
  input_tokens     BIGINT UNSIGNED NOT NULL DEFAULT 0,
  output_tokens    BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
                     ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (budget_day),
  CONSTRAINT chk_model_budget_nonnegative CHECK (
    budget_usd >= 0 AND reserved_usd >= 0 AND spent_usd >= 0
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
