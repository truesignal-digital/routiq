-- Stock, slice 4 (docs/specs/stock.md, #758): parts leave the store to a work
-- order or a vehicle, and come back. An issue moves the part's cost from the
-- store to the vehicle with an allocation entry: amount 0, two signed postings
-- in their own categories (+cost on the vehicle in PARTS, −cost on the branch
-- in STOCK_PURCHASE), so the vehicle shows the part once and Company Costs
-- show only what is still in the store.
--
-- Every statement is idempotent, so migration-replay.test.ts can re-apply the
-- file.

-- What kind of entry a row is. ORDINARY is every entry before this one and
-- every entry Money lists; ALLOCATION moves a cost and no money.
ALTER TABLE "financial_entries" ADD COLUMN IF NOT EXISTS "entry_kind" text DEFAULT 'ORDINARY' NOT NULL;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'financial_entries_entry_kind_ck' AND conrelid = 'financial_entries'::regclass) THEN
    ALTER TABLE financial_entries
      ADD CONSTRAINT financial_entries_entry_kind_ck CHECK (entry_kind IN ('ORDINARY', 'ALLOCATION'));
  END IF;
END $$;
--> statement-breakpoint

-- 0010 forbade an amount of 0. An allocation entry is exactly 0: its postings
-- cancel out (the balance trigger of 0031 still checks they sum to it).
ALTER TABLE financial_entries DROP CONSTRAINT IF EXISTS financial_entries_amount_nonzero_ck;
--> statement-breakpoint
ALTER TABLE financial_entries
  ADD CONSTRAINT financial_entries_amount_nonzero_ck CHECK (amount_minor <> 0 OR entry_kind = 'ALLOCATION');
--> statement-breakpoint

-- An allocation is always 0, an expense, paid by nothing (OTHER) to no
-- supplier (0053's party_id), and never a reversal of another entry: a return
-- is its own allocation, never a reversal.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'financial_entries_allocation_ck' AND conrelid = 'financial_entries'::regclass) THEN
    ALTER TABLE financial_entries
      ADD CONSTRAINT financial_entries_allocation_ck CHECK (
        entry_kind <> 'ALLOCATION'
        OR (amount_minor = 0 AND direction = 'EXPENSE' AND payment_method = 'OTHER' AND reverses_entry_id IS NULL AND party_id IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

-- 0053's guard (0042's with party_id) with the entry's kind added to what
-- never changes after insert.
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
    NEW.source_reference, NEW.estimate_status
  ) IS DISTINCT FROM ROW(
    OLD.category_id, OLD.economic_date, OLD.counterparty_name, OLD.description,
    OLD.amount_minor, OLD.currency, OLD.payment_method, OLD.payment_reference,
    OLD.source_reference, OLD.estimate_status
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

-- 0055 let a movement name the movement it reverses at most once: a receipt
-- is reversed once. An issue takes as many partial returns as it has parts
-- out, each naming it, so the uniqueness narrows to receipt reversals. Same
-- name, so the dispatcher's STOCK_RECEIPT_ALREADY_REVERSED mapping stands.
DROP INDEX IF EXISTS "stock_movements_reverses_uq";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_reverses_uq" ON "stock_movements" USING btree ("workspace_id","reverses_movement_id") WHERE "stock_movements"."kind" = 'RECEIPT_REVERSAL';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_ws_reverses_idx" ON "stock_movements" USING btree ("workspace_id","reverses_movement_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_ws_work_order_idx" ON "stock_movements" USING btree ("workspace_id","work_order_id");
--> statement-breakpoint

-- What an issue and a return may say: an issue takes out and names a vehicle
-- and no movement; a return puts back, names the issue and its vehicle.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_issue_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_issue_ck
      CHECK (
        (kind <> 'ISSUE' OR (quantity < 0 AND value_minor <= 0 AND asset_id IS NOT NULL AND reverses_movement_id IS NULL))
        AND (kind <> 'RETURN' OR (quantity > 0 AND value_minor >= 0 AND asset_id IS NOT NULL AND reverses_movement_id IS NOT NULL))
      );
  END IF;
END $$;
--> statement-breakpoint

-- "Pièces": where an issued part's cost lands on the vehicle, for every
-- workspace (a new one gets it from provisioning/packs/core.ts).
INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, profitability_layer, evidence_policy, active)
SELECT w.id, 'EXPENSE_CATEGORY', 'PARTS', 'Pièces', 'Parts', 'MAINTENANCE', 'RECEIPT_EXPECTED', true
FROM workspaces w
ON CONFLICT (workspace_id, kind, code) DO NOTHING;
--> statement-breakpoint

-- Approval defaults for the two commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts): issuing
-- and returning parts are Direction's, the Administrateur's and the
-- Technicien's, with no band. Idempotent.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('issue-stock', 'DIRECTOR'), ('issue-stock', 'ADMIN'), ('issue-stock', 'TECHNICIAN'),
    ('return-stock', 'DIRECTOR'), ('return-stock', 'ADMIN'), ('return-stock', 'TECHNICIAN')
) AS r(command_type, required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = r.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
    AND ar.amount_min_minor IS NULL
    AND ar.amount_max_minor IS NULL
);
