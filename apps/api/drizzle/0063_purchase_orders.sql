-- Purchase orders, slice 1 (docs/specs/stock-management.md, ADR-0017): ask to
-- buy parts from one supplier for one store, and wait for a second person.
-- purchase_orders holds the order and its number; purchase_order_revisions
-- each version submitted, with the decision on it; purchase_order_lines what
-- that version asked for. Nothing here moves stock or money.
--
-- Table conventions as in 0054 and 0057: composite tenant FKs, RLS with
-- FORCE, explicit grants. Every statement is idempotent, so
-- migration-replay.test.ts can re-apply the file.

CREATE TABLE IF NOT EXISTS "purchase_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"line_key" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_order_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"party_id" uuid NOT NULL,
	"supplier_name" text NOT NULL,
	"state" text NOT NULL,
	"total_minor" bigint NOT NULL,
	"submitted_by_principal_id" uuid NOT NULL,
	"decided_by_principal_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_kind" text,
	"decision_note" text,
	"rejected_reason" text,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"requester_principal_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_principal_id" uuid,
	"cancel_reason" text,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_lines_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_order_lines'::regclass) THEN
    ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_lines_revision_id_purchase_order_revisions_id_fk' AND conrelid = 'purchase_order_lines'::regclass) THEN
    ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_revision_id_purchase_order_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."purchase_order_revisions"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_lines_item_id_inventory_items_id_fk' AND conrelid = 'purchase_order_lines'::regclass) THEN
    ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_lines_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_order_lines'::regclass) THEN
    ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_order_id_purchase_orders_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_party_id_parties_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_submitted_by_principal_id_principals_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_submitted_by_principal_id_principals_id_fk" FOREIGN KEY ("submitted_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_decided_by_principal_id_principals_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_decided_by_principal_id_principals_id_fk" FOREIGN KEY ("decided_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE "purchase_order_revisions" ADD CONSTRAINT "purchase_order_revisions_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_requester_principal_id_principals_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_requester_principal_id_principals_id_fk" FOREIGN KEY ("requester_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_branch_id_branches_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_store_id_stock_locations_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_store_id_stock_locations_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_cancelled_by_principal_id_principals_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_cancelled_by_principal_id_principals_id_fk" FOREIGN KEY ("cancelled_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_lines_ws_id_uq" ON "purchase_order_lines" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_lines_revision_key_uq" ON "purchase_order_lines" USING btree ("workspace_id","revision_id","line_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_order_lines_ws_item_idx" ON "purchase_order_lines" USING btree ("workspace_id","item_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_revisions_ws_id_uq" ON "purchase_order_revisions" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_revisions_order_no_uq" ON "purchase_order_revisions" USING btree ("workspace_id","order_id","revision_no");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_revisions_waiting_uq" ON "purchase_order_revisions" USING btree ("workspace_id","order_id") WHERE state = 'SUBMITTED';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_ws_id_uq" ON "purchase_orders" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_ws_number_uq" ON "purchase_orders" USING btree ("workspace_id","order_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_orders_ws_created_idx" ON "purchase_orders" USING btree ("workspace_id","created_at","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_orders_ws_branch_idx" ON "purchase_orders" USING btree ("workspace_id","branch_id");
--> statement-breakpoint
-- Composite tenant FKs (§4.4 layer 3): an order names a branch, a store, a
-- supplier, parts and commands of its own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('purchase_orders', 'purchase_orders_ws_branch_fk', 'branch_id', 'branches'),
      ('purchase_orders', 'purchase_orders_ws_store_fk', 'store_id', 'stock_locations'),
      ('purchase_orders', 'purchase_orders_ws_command_fk', 'created_by_command_id', 'commands'),
      ('purchase_order_revisions', 'purchase_order_revisions_ws_order_fk', 'order_id', 'purchase_orders'),
      ('purchase_order_revisions', 'purchase_order_revisions_ws_party_fk', 'party_id', 'parties'),
      ('purchase_order_revisions', 'purchase_order_revisions_ws_command_fk', 'created_by_command_id', 'commands'),
      ('purchase_order_lines', 'purchase_order_lines_ws_revision_fk', 'revision_id', 'purchase_order_revisions'),
      ('purchase_order_lines', 'purchase_order_lines_ws_item_fk', 'item_id', 'inventory_items'),
      ('purchase_order_lines', 'purchase_order_lines_ws_command_fk', 'created_by_command_id', 'commands')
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
-- A cancelled order says who, when and why, or it is not cancelled.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_orders_values_ck' AND conrelid = 'purchase_orders'::regclass) THEN
    ALTER TABLE purchase_orders
      ADD CONSTRAINT purchase_orders_values_ck
      CHECK (
        order_number > 0
        AND (cancelled_at IS NULL) = (cancelled_by_principal_id IS NULL)
        AND (cancelled_at IS NULL) = (cancel_reason IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint
-- A decided version names who, when and how; a rejected one says why. Only the
-- person who submitted a version can have approved it without review.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_revisions_values_ck' AND conrelid = 'purchase_order_revisions'::regclass) THEN
    ALTER TABLE purchase_order_revisions
      ADD CONSTRAINT purchase_order_revisions_values_ck
      CHECK (
        state IN ('SUBMITTED', 'APPROVED', 'REJECTED', 'WITHDRAWN')
        AND revision_no > 0
        AND total_minor >= 0
        AND (state IN ('APPROVED', 'REJECTED')) = (decided_at IS NOT NULL)
        AND (decided_at IS NULL) = (decided_by_principal_id IS NULL)
        AND (state = 'APPROVED') = (decision_kind IS NOT NULL)
        AND (decision_kind IS NULL OR decision_kind IN ('REVIEWED', 'SELF_APPROVED', 'KEPT_APPROVAL'))
        AND (decision_kind IS DISTINCT FROM 'REVIEWED' OR decided_by_principal_id <> submitted_by_principal_id)
        AND (decision_kind IS DISTINCT FROM 'SELF_APPROVED' OR decided_by_principal_id = submitted_by_principal_id)
        AND (state = 'REJECTED') = (rejected_reason IS NOT NULL)
      );
  END IF;
END $$;
--> statement-breakpoint
-- Whole units, and a price of 0 for what the supplier gives free.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_order_lines_values_ck' AND conrelid = 'purchase_order_lines'::regclass) THEN
    ALTER TABLE purchase_order_lines
      ADD CONSTRAINT purchase_order_lines_values_ck
      CHECK (
        line_no > 0 AND quantity > 0 AND unit_price_minor >= 0
      );
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_orders' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_orders
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_order_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_revisions FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_order_revisions' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_order_revisions
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_order_lines' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_order_lines
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
-- Runtime grants (§4.4 layer 1): a decision updates a revision and a
-- cancellation updates its order; a line is never changed. Nothing is deleted.
GRANT SELECT, INSERT, UPDATE ON purchase_orders, purchase_order_revisions TO routiq_app;
GRANT SELECT, INSERT ON purchase_order_lines TO routiq_app;
--> statement-breakpoint
-- Approval defaults for the five commands, for workspaces that predate them
-- (a new workspace gets the same rows from provisioning/packs/core.ts). The
-- band of submit-purchase-order runs from 1 down to 0, which no amount meets:
-- every order waits for a second person.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, r.amount_min_minor, r.amount_max_minor, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('submit-purchase-order', 'DIRECTOR', 1::bigint, 0::bigint),
    ('submit-purchase-order', 'ADMIN', 1, 0),
    ('submit-purchase-order', 'TECHNICIAN', 1, 0),
    ('approve-purchase-order', 'DIRECTOR', NULL, NULL),
    ('approve-purchase-order', 'ADMIN', NULL, NULL),
    ('reject-purchase-order', 'DIRECTOR', NULL, NULL),
    ('reject-purchase-order', 'ADMIN', NULL, NULL),
    ('self-approve-purchase-order', 'DIRECTOR', NULL, NULL),
    ('cancel-purchase-order', 'DIRECTOR', NULL, NULL),
    ('cancel-purchase-order', 'ADMIN', NULL, NULL),
    ('cancel-purchase-order', 'TECHNICIAN', NULL, NULL)
) AS r(command_type, required_role, amount_min_minor, amount_max_minor)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = r.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
