-- Who paid for a repair, and what is still owed (docs/specs/payments.md,
-- ADR-0019, #891, first use of #99). expense_settlements holds one answer to
-- "who paid?" for the cost entries that name it; payments the money that
-- changed hands since. A payment is never a cost: it has no category and no
-- posting. Entries recorded before this keep a null settlement_id, which reads
-- as "nobody was asked", never as paid.
--
-- Table conventions as in 0063: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file.

CREATE TABLE IF NOT EXISTS "expense_settlements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"currency" char(3) NOT NULL,
	"paid_by" text NOT NULL,
	"person_id" uuid,
	"party_id" uuid,
	"payee_name" text,
	"cash_given_minor" bigint,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"settlement_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_on" date NOT NULL,
	"counts_on" date NOT NULL,
	"note" text,
	"reverses_payment_id" uuid,
	"reversal_reason_code" text,
	"reversal_reason_text" text,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "financial_entries" ADD COLUMN IF NOT EXISTS "settlement_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_workspace_id_workspaces_id_fk' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE "expense_settlements" ADD CONSTRAINT "expense_settlements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_branch_id_branches_id_fk' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE "expense_settlements" ADD CONSTRAINT "expense_settlements_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_person_id_persons_id_fk' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE "expense_settlements" ADD CONSTRAINT "expense_settlements_person_id_persons_id_fk" FOREIGN KEY ("person_id") REFERENCES "public"."persons"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_party_id_parties_id_fk' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE "expense_settlements" ADD CONSTRAINT "expense_settlements_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_created_by_command_id_commands_id_fk' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE "expense_settlements" ADD CONSTRAINT "expense_settlements_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_workspace_id_workspaces_id_fk' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_branch_id_branches_id_fk' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_settlement_id_expense_settlements_id_fk' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_settlement_id_expense_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."expense_settlements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_reverses_payment_id_payments_id_fk' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_reverses_payment_id_payments_id_fk" FOREIGN KEY ("reverses_payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_created_by_command_id_commands_id_fk' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "expense_settlements_ws_id_uq" ON "expense_settlements" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "expense_settlements_ws_created_idx" ON "expense_settlements" USING btree ("workspace_id","created_at","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_ws_id_uq" ON "payments" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payments_reverses_uq" ON "payments" USING btree ("workspace_id","reverses_payment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_ws_settlement_idx" ON "payments" USING btree ("workspace_id","settlement_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payments_ws_counts_on_idx" ON "payments" USING btree ("workspace_id","counts_on");
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'financial_entries_settlement_id_expense_settlements_id_fk' AND conrelid = 'financial_entries'::regclass) THEN
    ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_settlement_id_expense_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."expense_settlements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "financial_entries_ws_settlement_idx" ON "financial_entries" USING btree ("workspace_id","settlement_id") WHERE "financial_entries"."settlement_id" is not null;
--> statement-breakpoint
-- Composite tenant FKs (§4.4 layer 3): a settlement, its entries and its
-- payments name rows of their own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('expense_settlements', 'expense_settlements_ws_branch_fk', 'branch_id', 'branches'),
      ('expense_settlements', 'expense_settlements_ws_person_fk', 'person_id', 'persons'),
      ('expense_settlements', 'expense_settlements_ws_party_fk', 'party_id', 'parties'),
      ('expense_settlements', 'expense_settlements_ws_command_fk', 'created_by_command_id', 'commands'),
      ('payments', 'payments_ws_branch_fk', 'branch_id', 'branches'),
      ('payments', 'payments_ws_settlement_fk', 'settlement_id', 'expense_settlements'),
      ('payments', 'payments_ws_reverses_fk', 'reverses_payment_id', 'payments'),
      ('payments', 'payments_ws_command_fk', 'created_by_command_id', 'commands'),
      ('financial_entries', 'financial_entries_ws_settlement_fk', 'settlement_id', 'expense_settlements')
    ) AS t(tbl, conname, col, ref)
  LOOP
    IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = fk.conname AND conrelid = fk.tbl::regclass) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (workspace_id, %I) REFERENCES %I(workspace_id, id)',
        fk.tbl, fk.conname, fk.col, fk.ref
      );
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
-- Each answer fills its own columns and no other.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'expense_settlements_values_ck' AND conrelid = 'expense_settlements'::regclass) THEN
    ALTER TABLE expense_settlements
      ADD CONSTRAINT expense_settlements_values_ck
      CHECK (
        currency = 'XAF'
        AND paid_by IN ('CASH_DESK', 'PERSON', 'NOT_PAID')
        AND (paid_by = 'CASH_DESK') = (cash_given_minor IS NOT NULL)
        AND (cash_given_minor IS NULL OR cash_given_minor > 0)
        AND (paid_by <> 'NOT_PAID' OR person_id IS NULL)
        AND (paid_by = 'NOT_PAID' OR (party_id IS NULL AND payee_name IS NULL))
        AND (party_id IS NULL OR payee_name IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint
-- A payment is above zero; only a cancellation is below, and it says why.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'payments_values_ck' AND conrelid = 'payments'::regclass) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_values_ck
      CHECK (
        currency = 'XAF'
        AND direction IN ('OUT', 'IN')
        AND method IN ('CASH', 'MOMO', 'OM', 'BANK', 'OTHER')
        AND amount_minor <> 0
        AND (amount_minor < 0) = (reverses_payment_id IS NOT NULL)
        AND (reverses_payment_id IS NULL) = (reversal_reason_code IS NULL)
        AND (reversal_reason_text IS NULL OR reverses_payment_id IS NOT NULL)
        AND (reversal_reason_code IS DISTINCT FROM 'OTHER' OR reversal_reason_text IS NOT NULL)
      );
  END IF;
END $$;
--> statement-breakpoint
-- 0010's list with ON_ACCOUNT: nothing had been paid when the cost was
-- recorded. Such an entry names the settlement that says who is owed.
ALTER TABLE financial_entries DROP CONSTRAINT IF EXISTS financial_entries_payment_method_ck;
ALTER TABLE financial_entries
  ADD CONSTRAINT financial_entries_payment_method_ck
  CHECK (payment_method IN ('CASH', 'MOMO', 'OM', 'BANK', 'OTHER', 'ON_ACCOUNT'));
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'financial_entries_on_account_ck' AND conrelid = 'financial_entries'::regclass) THEN
    ALTER TABLE financial_entries
      ADD CONSTRAINT financial_entries_on_account_ck
      CHECK (payment_method <> 'ON_ACCOUNT' OR settlement_id IS NOT NULL);
  END IF;
END $$;
--> statement-breakpoint
-- 0067's guard with the settlement added to what never changes after insert.
CREATE OR REPLACE FUNCTION guard_financial_entry_update() RETURNS trigger AS $$
BEGIN
  IF ROW(
    NEW.workspace_id, NEW.entry_number, NEW.direction, NEW.branch_id,
    NEW.reverses_entry_id, NEW.reversal_reason_code, NEW.reversal_reason_text,
    NEW.party_id, NEW.entry_kind, NEW.settlement_id, NEW.created_by_command_id, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.workspace_id, OLD.entry_number, OLD.direction, OLD.branch_id,
    OLD.reverses_entry_id, OLD.reversal_reason_code, OLD.reversal_reason_text,
    OLD.party_id, OLD.entry_kind, OLD.settlement_id, OLD.created_by_command_id, OLD.created_at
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
ALTER TABLE expense_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_settlements FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'expense_settlements' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON expense_settlements
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'payments' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON payments
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
-- Runtime grants (§4.4 layer 1): both are only ever added to.
GRANT SELECT, INSERT ON expense_settlements, payments TO routiq_app;
--> statement-breakpoint
-- Approval defaults for the two commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts).
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('record-payment', 'DIRECTOR'),
    ('record-payment', 'FINANCE'),
    ('record-payment', 'CASHIER'),
    ('reverse-payment', 'DIRECTOR'),
    ('reverse-payment', 'FINANCE')
) AS r(command_type, required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = r.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
