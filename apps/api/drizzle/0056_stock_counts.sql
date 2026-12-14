-- Stock, slice 6 (docs/specs/stock.md, #759): count the store, and adjust it
-- only once an Administrateur approves. stock_counts holds a count with the
-- system quantity at the time it was made; a count that differs waits
-- SUBMITTED, so a balance never contains an undecided figure. Approval writes
-- an ADJUSTMENT movement of `counted − on hand at approval`, priced at the
-- store's average, and an allocation entry (+value in STOCK_ADJUSTMENT, −value
-- in STOCK_PURCHASE, both on the branch).
--
-- Table conventions as in 0053 and 0054: composite tenant FKs, RLS with
-- FORCE, explicit grants. Every statement is idempotent, so
-- migration-replay.test.ts can re-apply the file.

CREATE TABLE IF NOT EXISTS "stock_counts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"counted_quantity" integer NOT NULL,
	"system_quantity" integer NOT NULL,
	"reason_code" text,
	"reason_text" text,
	"status" text NOT NULL,
	"counted_by_principal_id" uuid NOT NULL,
	"counted_by_role" text NOT NULL,
	"decided_by_principal_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"rejected_reason" text,
	"adjustment_movement_id" uuid,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_workspace_id_workspaces_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_item_id_inventory_items_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_location_id_stock_locations_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_location_id_stock_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_counted_by_principal_id_principals_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_counted_by_principal_id_principals_id_fk" FOREIGN KEY ("counted_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_decided_by_principal_id_principals_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_decided_by_principal_id_principals_id_fk" FOREIGN KEY ("decided_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_adjustment_movement_id_stock_movements_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_adjustment_movement_id_stock_movements_id_fk" FOREIGN KEY ("adjustment_movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_created_by_command_id_commands_id_fk' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_ws_id_uq" ON "stock_counts" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_counts_ws_status_created_idx" ON "stock_counts" USING btree ("workspace_id","status","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_counts_ws_item_idx" ON "stock_counts" USING btree ("workspace_id","item_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_counts_ws_adjustment_uq" ON "stock_counts" USING btree ("workspace_id","adjustment_movement_id");
--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): a count names a part, a store, a
-- movement and a command of its own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('stock_counts', 'stock_counts_ws_item_fk', 'item_id', 'inventory_items'),
      ('stock_counts', 'stock_counts_ws_location_fk', 'location_id', 'stock_locations'),
      ('stock_counts', 'stock_counts_ws_adjustment_fk', 'adjustment_movement_id', 'stock_movements'),
      ('stock_counts', 'stock_counts_ws_command_fk', 'created_by_command_id', 'commands')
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

-- What a count may say. The statuses and reasons of @routiq/contracts; a
-- count is a whole number of 0 or more; a count that differs from the system
-- carries a reason, and OTHER carries words; a decided count names who and
-- when; a rejected one says why; only an approved one names a movement.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_counts_values_ck' AND conrelid = 'stock_counts'::regclass) THEN
    ALTER TABLE stock_counts
      ADD CONSTRAINT stock_counts_values_ck
      CHECK (
        status IN ('SUBMITTED', 'APPROVED', 'REJECTED')
        AND (reason_code IS NULL OR reason_code IN ('DAMAGED', 'LOST', 'FOUND', 'ENTRY_ERROR', 'OTHER'))
        AND counted_quantity >= 0
        AND (counted_quantity = system_quantity OR reason_code IS NOT NULL)
        AND (reason_code IS DISTINCT FROM 'OTHER' OR reason_text IS NOT NULL)
        AND (status = 'SUBMITTED' OR decided_at IS NOT NULL)
        AND (status <> 'REJECTED' OR (rejected_reason IS NOT NULL AND decided_by_principal_id IS NOT NULL))
        AND (status = 'APPROVED' OR adjustment_movement_id IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

-- An adjustment comes from a count: it names no vehicle, work order or
-- movement it reverses, and it carries the count's reason.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_adjustment_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_adjustment_ck
      CHECK (
        kind <> 'ADJUSTMENT'
        OR (asset_id IS NULL AND work_order_id IS NULL AND reverses_movement_id IS NULL AND reason_code IS NOT NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_counts FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'stock_counts' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON stock_counts
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint

-- Runtime grants (§4.4 layer 1): a count is decided by an UPDATE of its
-- status; it is never deleted.
GRANT SELECT, INSERT, UPDATE ON stock_counts TO routiq_app;
--> statement-breakpoint

-- "Écarts d'inventaire": where an approved count's difference lands, for
-- every workspace (a new one gets it from provisioning/packs/core.ts).
-- Shrinkage is a visible company cost; found stock reduces it.
INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, profitability_layer, evidence_policy, active)
SELECT w.id, 'EXPENSE_CATEGORY', 'STOCK_ADJUSTMENT', 'Écarts d''inventaire', 'Stock count differences', 'MAINTENANCE', 'NO_RECEIPT_EXPECTED', true
FROM workspaces w
ON CONFLICT (workspace_id, kind, code) DO NOTHING;
--> statement-breakpoint

-- Approval defaults for the three commands, for workspaces that predate them
-- (a new workspace gets the same rows from provisioning/packs/core.ts): the
-- Administrateur and the Technicien count; the Administrateur decides, and
-- Direction too, which the handler narrows to an Administrateur's own count
-- (Proposed 3). The counter is refused by the dispatcher's maker check.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('count-stock', 'ADMIN'), ('count-stock', 'TECHNICIAN'),
    ('approve-stock-count', 'DIRECTOR'), ('approve-stock-count', 'ADMIN'),
    ('reject-stock-count', 'DIRECTOR'), ('reject-stock-count', 'ADMIN')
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
