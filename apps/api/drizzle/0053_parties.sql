-- Suppliers (#754, ADR-0016): one `parties` table in core, a party taking the
-- supplier role through `supplier_kind`, and `financial_entries.party_id` so an
-- expense names the supplier it paid. Existing entries keep their typed
-- `counterparty_name` with `party_id` null: nothing is matched by name.
--
-- Table conventions as in 0050: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file if it is ever renumbered.

CREATE TABLE IF NOT EXISTS "parties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"display_name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"party_type" text DEFAULT 'COMPANY' NOT NULL,
	"supplier_kind" text,
	"phone" text,
	"active" boolean DEFAULT true NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

--> statement-breakpoint

ALTER TABLE "financial_entries" ADD COLUMN IF NOT EXISTS "party_id" uuid;

--> statement-breakpoint

-- Single-column FKs, as drizzle-kit derives them from schema.ts; the composite
-- tenant FKs below subsume them, and both are kept so the database matches the
-- generated snapshot.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'parties_workspace_id_workspaces_id_fk'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE "parties" ADD CONSTRAINT "parties_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'parties_created_by_command_id_commands_id_fk'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE "parties" ADD CONSTRAINT "parties_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "parties_ws_id_uq" ON "parties" USING btree ("workspace_id","id");

--> statement-breakpoint

-- ADR-0016: two active parties may not share a normalized name. The command
-- answers PARTY_NAME_TAKEN first; this is the race backstop. A deactivated
-- party frees its name.
CREATE UNIQUE INDEX IF NOT EXISTS "parties_ws_active_name_uq" ON "parties" USING btree ("workspace_id","normalized_name") WHERE "parties"."active";

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'financial_entries_party_id_parties_id_fk'
      AND conrelid = 'financial_entries'::regclass
  ) THEN
    ALTER TABLE "financial_entries" ADD CONSTRAINT "financial_entries_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

-- The kinds of SUPPLIER_KINDS in @routiq/contracts; null when the party is
-- not a supplier. The party types the ADR names.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'parties_supplier_kind_ck'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE parties
      ADD CONSTRAINT parties_supplier_kind_ck
      CHECK (supplier_kind IS NULL OR supplier_kind IN ('GARAGE', 'FUEL_STATION', 'PARTS_SELLER', 'OTHER'));
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'parties_party_type_ck'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE parties
      ADD CONSTRAINT parties_party_type_ck
      CHECK (party_type IN ('COMPANY', 'INDIVIDUAL'));
  END IF;
END $$;

--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): a party names a command of its own
-- workspace, and an entry names a party of its own workspace, so a
-- cross-tenant supplier cannot be written.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'parties_ws_created_by_command_fk'
      AND conrelid = 'parties'::regclass
  ) THEN
    ALTER TABLE parties
      ADD CONSTRAINT parties_ws_created_by_command_fk
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'financial_entries_ws_party_fk'
      AND conrelid = 'financial_entries'::regclass
  ) THEN
    ALTER TABLE financial_entries
      ADD CONSTRAINT financial_entries_ws_party_fk
      FOREIGN KEY (workspace_id, party_id) REFERENCES parties(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS financial_entries_ws_party_idx
  ON financial_entries (workspace_id, party_id)
  WHERE party_id IS NOT NULL;

--> statement-breakpoint

ALTER TABLE parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'parties'
      AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON parties
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;

--> statement-breakpoint

-- Runtime grants (§4.4 layer 1). Never deleted: a party is deactivated and
-- keeps its history. financial_entries already grants table-wide SELECT,
-- INSERT and UPDATE (0010), which covers the new column.
GRANT SELECT, INSERT, UPDATE ON parties TO routiq_app;

--> statement-breakpoint

-- 0042's guard with party_id added to what never changes after insert: the
-- supplier an entry paid is part of what it said, and update-pending-entry
-- has no supplier field. A wrong supplier is cancelled and recorded again.
CREATE OR REPLACE FUNCTION guard_financial_entry_update() RETURNS trigger AS $$
BEGIN
  IF ROW(
    NEW.workspace_id, NEW.entry_number, NEW.direction, NEW.branch_id,
    NEW.reverses_entry_id, NEW.reversal_reason_code, NEW.reversal_reason_text,
    NEW.party_id, NEW.created_by_command_id, NEW.created_at
  ) IS DISTINCT FROM ROW(
    OLD.workspace_id, OLD.entry_number, OLD.direction, OLD.branch_id,
    OLD.reverses_entry_id, OLD.reversal_reason_code, OLD.reversal_reason_text,
    OLD.party_id, OLD.created_by_command_id, OLD.created_at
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

-- Approval defaults for the new commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts). Without
-- them every role would meet APPROVAL_REQUIRED. register-supplier: every role
-- that records expenses, so the picker can create one from the form;
-- update-supplier: Direction, the Administrators and Finance.
-- Idempotent: NOT EXISTS per workspace, command and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, c.command_type, NULL, NULL, NULL, NULL, c.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('register-supplier', 'DIRECTOR'),
    ('register-supplier', 'ADMIN'),
    ('register-supplier', 'FINANCE'),
    ('register-supplier', 'CASHIER'),
    ('register-supplier', 'TECHNICIAN'),
    ('register-supplier', 'DRIVER'),
    ('update-supplier', 'DIRECTOR'),
    ('update-supplier', 'ADMIN'),
    ('update-supplier', 'FINANCE')
) AS c(command_type, required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = c.command_type
    AND ar.required_role = c.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
    AND ar.amount_min_minor IS NULL
    AND ar.amount_max_minor IS NULL
);
