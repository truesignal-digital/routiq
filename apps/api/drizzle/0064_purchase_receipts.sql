-- Purchase orders, slice 2 (docs/specs/stock-management.md, ADR-0017): what a
-- delivery brought against an approved order. purchase_receipts holds the
-- delivery; purchase_receipt_lines what went into the store, one stock
-- movement each; purchase_receipt_refusals what stayed the supplier's.
--
-- Table conventions as in 0063: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file.

CREATE TABLE IF NOT EXISTS "purchase_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_key" uuid NOT NULL,
	"accepted_qty" integer NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_receipt_refusals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"line_key" uuid,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "purchase_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"store_id" uuid NOT NULL,
	"received_by_principal_id" uuid NOT NULL,
	"economic_date" date NOT NULL,
	"delivery_note_number" text,
	"allocation_entry_id" uuid,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "purchase_receipt_line_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_lines_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_receipt_lines'::regclass) THEN
    ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_lines_receipt_id_purchase_receipts_id_fk' AND conrelid = 'purchase_receipt_lines'::regclass) THEN
    ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_receipt_id_purchase_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."purchase_receipts"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_refusals_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_receipt_refusals'::regclass) THEN
    ALTER TABLE "purchase_receipt_refusals" ADD CONSTRAINT "purchase_receipt_refusals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_refusals_receipt_id_purchase_receipts_id_fk' AND conrelid = 'purchase_receipt_refusals'::regclass) THEN
    ALTER TABLE "purchase_receipt_refusals" ADD CONSTRAINT "purchase_receipt_refusals_receipt_id_purchase_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."purchase_receipts"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_refusals_item_id_inventory_items_id_fk' AND conrelid = 'purchase_receipt_refusals'::regclass) THEN
    ALTER TABLE "purchase_receipt_refusals" ADD CONSTRAINT "purchase_receipt_refusals_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_workspace_id_workspaces_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_order_id_purchase_orders_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_order_id_purchase_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_revision_id_purchase_order_revisions_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_revision_id_purchase_order_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."purchase_order_revisions"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_store_id_stock_locations_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_store_id_stock_locations_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_received_by_principal_id_principals_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_received_by_principal_id_principals_id_fk" FOREIGN KEY ("received_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_allocation_entry_id_financial_entries_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_allocation_entry_id_financial_entries_id_fk" FOREIGN KEY ("allocation_entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipts_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_receipts'::regclass) THEN
    ALTER TABLE "purchase_receipts" ADD CONSTRAINT "purchase_receipts_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_lines_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_receipt_lines'::regclass) THEN
    ALTER TABLE "purchase_receipt_lines" ADD CONSTRAINT "purchase_receipt_lines_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_refusals_created_by_command_id_commands_id_fk' AND conrelid = 'purchase_receipt_refusals'::regclass) THEN
    ALTER TABLE "purchase_receipt_refusals" ADD CONSTRAINT "purchase_receipt_refusals_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_lines_ws_id_uq" ON "purchase_receipt_lines" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_lines_receipt_key_uq" ON "purchase_receipt_lines" USING btree ("workspace_id","receipt_id","line_key");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_refusals_ws_id_uq" ON "purchase_receipt_refusals" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_refusals_receipt_line_uq" ON "purchase_receipt_refusals" USING btree ("workspace_id","receipt_id","line_no");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_ws_id_uq" ON "purchase_receipts" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_receipts_ws_order_idx" ON "purchase_receipts" USING btree ("workspace_id","order_id","created_at");
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_purchase_receipt_line_id_purchase_receipt_lines_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_purchase_receipt_line_id_purchase_receipt_lines_id_fk" FOREIGN KEY ("purchase_receipt_line_id") REFERENCES "public"."purchase_receipt_lines"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_purchase_receipt_line_uq" ON "stock_movements" USING btree ("workspace_id","purchase_receipt_line_id");
--> statement-breakpoint
-- Composite tenant FKs (§4.4 layer 3): a delivery names an order, a store, an
-- entry, parts and a command of its own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('purchase_receipts', 'purchase_receipts_ws_order_fk', 'order_id', 'purchase_orders'),
      ('purchase_receipts', 'purchase_receipts_ws_revision_fk', 'revision_id', 'purchase_order_revisions'),
      ('purchase_receipts', 'purchase_receipts_ws_store_fk', 'store_id', 'stock_locations'),
      ('purchase_receipts', 'purchase_receipts_ws_entry_fk', 'allocation_entry_id', 'financial_entries'),
      ('purchase_receipts', 'purchase_receipts_ws_command_fk', 'created_by_command_id', 'commands'),
      ('purchase_receipt_lines', 'purchase_receipt_lines_ws_receipt_fk', 'receipt_id', 'purchase_receipts'),
      ('purchase_receipt_lines', 'purchase_receipt_lines_ws_command_fk', 'created_by_command_id', 'commands'),
      ('purchase_receipt_refusals', 'purchase_receipt_refusals_ws_receipt_fk', 'receipt_id', 'purchase_receipts'),
      ('purchase_receipt_refusals', 'purchase_receipt_refusals_ws_item_fk', 'item_id', 'inventory_items'),
      ('purchase_receipt_refusals', 'purchase_receipt_refusals_ws_command_fk', 'created_by_command_id', 'commands'),
      ('stock_movements', 'stock_movements_ws_purchase_receipt_line_fk', 'purchase_receipt_line_id', 'purchase_receipt_lines')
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
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_lines_values_ck' AND conrelid = 'purchase_receipt_lines'::regclass) THEN
    ALTER TABLE purchase_receipt_lines
      ADD CONSTRAINT purchase_receipt_lines_values_ck CHECK (accepted_qty > 0);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'purchase_receipt_refusals_values_ck' AND conrelid = 'purchase_receipt_refusals'::regclass) THEN
    ALTER TABLE purchase_receipt_refusals
      ADD CONSTRAINT purchase_receipt_refusals_values_ck
      CHECK (line_no > 0 AND quantity > 0 AND reason IN ('DAMAGED', 'WRONG_ITEM', 'OVER_ORDER'));
  END IF;
END $$;
--> statement-breakpoint
-- Only goods coming in name a delivery line.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_purchase_receipt_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_purchase_receipt_ck
      CHECK (purchase_receipt_line_id IS NULL OR kind = 'RECEIPT');
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipts FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_receipts' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_receipts
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt_lines FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_receipt_lines' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_receipt_lines
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE purchase_receipt_refusals ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_receipt_refusals FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'purchase_receipt_refusals' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON purchase_receipt_refusals
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
-- Runtime grants (§4.4 layer 1): a delivery is written once and never changed.
GRANT SELECT, INSERT ON purchase_receipts, purchase_receipt_lines, purchase_receipt_refusals TO routiq_app;
--> statement-breakpoint
-- The other side of the store's value until the supplier's invoice, for
-- workspaces that predate it (a new one gets it from provisioning/packs/core.ts).
INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, profitability_layer, evidence_policy, active)
SELECT w.id, 'EXPENSE_CATEGORY', 'STOCK_RECEIVED_NOT_INVOICED', 'Reçu, non facturé', 'Received, not invoiced', 'MAINTENANCE', 'NO_RECEIPT_EXPECTED', true
FROM workspaces w
ON CONFLICT (workspace_id, kind, code) DO NOTHING;
--> statement-breakpoint
-- Approval defaults, as above: goods that arrived are a fact, with no band.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'receive-purchase-order', NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN'), ('TECHNICIAN')) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'receive-purchase-order'
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
