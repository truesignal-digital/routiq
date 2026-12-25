-- Fuel litres (#766): a fuel expense may say how many litres it bought, and a
-- vehicle may say what it runs on and how much its tanks hold. All three are
-- optional: an entry or a vehicle from before this reads "not recorded", and
-- nothing works the litres out from the amount.
--
-- Every statement is idempotent, so migration-replay.test.ts can re-apply the
-- file.

ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "fuel_type_code" text;
--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "tank_litres" integer;
--> statement-breakpoint
ALTER TABLE "financial_entries" ADD COLUMN IF NOT EXISTS "litres" numeric(6, 1);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'assets_tank_litres_ck' AND conrelid = 'assets'::regclass) THEN
    ALTER TABLE assets
      ADD CONSTRAINT assets_tank_litres_ck CHECK (tank_litres > 0);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'financial_entries_litres_ck' AND conrelid = 'financial_entries'::regclass) THEN
    ALTER TABLE financial_entries
      ADD CONSTRAINT financial_entries_litres_ck CHECK (
        litres IS NULL
        OR (litres > 0 AND direction = 'EXPENSE' AND entry_kind = 'ORDINARY' AND reverses_entry_id IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

-- 0056's guard with the litres added to what never changes once the entry is
-- decided.
CREATE OR REPLACE FUNCTION guard_financial_entry_update() RETURNS trigger AS $$
BEGIN
  IF ROW(
    NEW.workspace_id, NEW.entry_number, NEW.direction, NEW.branch_id,
    NEW.reverses_entry_id, NEW.reversal_reason_code, NEW.reversal_reason_text,
    NEW.party_id, NEW.entry_kind, NEW.created_by_command_id, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.workspace_id, OLD.entry_number, OLD.direction, OLD.branch_id,
    OLD.reverses_entry_id, OLD.reversal_reason_code, OLD.reversal_reason_text,
    OLD.party_id, OLD.entry_kind, OLD.created_by_command_id, OLD.created_at
  ) THEN
    RAISE EXCEPTION 'financial entry identity is immutable'
      USING ERRCODE = 'check_violation';
  END IF;

  IF ROW(
    NEW.category_id, NEW.economic_date, NEW.counterparty_name, NEW.description,
    NEW.amount_minor, NEW.currency, NEW.payment_method, NEW.payment_reference,
    NEW.source_reference, NEW.estimate_status, NEW.litres
  ) IS DISTINCT FROM ROW(
    OLD.category_id, OLD.economic_date, OLD.counterparty_name, OLD.description,
    OLD.amount_minor, OLD.currency, OLD.payment_method, OLD.payment_reference,
    OLD.source_reference, OLD.estimate_status, OLD.litres
  ) AND NOT (
    OLD.status = 'SUBMITTED' AND NEW.status = 'SUBMITTED'
    AND OLD.posting_period_id IS NULL AND NEW.posting_period_id IS NULL
  ) THEN
    RAISE EXCEPTION 'financial entry economic facts are immutable once decided'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.posting_period_id IS NOT NULL
     AND NEW.posting_period_id IS DISTINCT FROM OLD.posting_period_id THEN
    RAISE EXCEPTION 'financial entry posting period is immutable once assigned'
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.posted_at IS NOT NULL AND NEW.posted_at IS DISTINCT FROM OLD.posted_at THEN
    RAISE EXCEPTION 'financial entry posted_at is immutable once assigned'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.is_late_posting IS DISTINCT FROM OLD.is_late_posting
     AND NOT (OLD.posting_period_id IS NULL AND NEW.posting_period_id IS NOT NULL) THEN
    RAISE EXCEPTION 'late-posting flag may change only during initial posting'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- The starting list; provisioning/packs/core.ts gives a new workspace the same.
INSERT INTO "categories" ("workspace_id", "kind", "code", "label_fr", "label_en", "active")
SELECT w.id, 'FUEL_TYPE', c.code, c.label_fr, c.label_en, true
FROM "workspaces" w
CROSS JOIN (VALUES
  ('DIESEL', 'Gasoil', 'Diesel'),
  ('PETROL', 'Essence', 'Petrol'),
  ('OTHER', 'Autre', 'Other')
) AS c(code, label_fr, label_en)
ON CONFLICT ("workspace_id", "kind", "code") DO NOTHING;
