-- Stock, slice 3 (docs/specs/stock.md, #757): receipts into the store.
-- stock_movements is the append-only quantity and value ledger; stock_buckets
-- is its cache, one row per part and store, written by the same command in the
-- same transaction. receive-stock writes a RECEIPT and the supplier invoice in
-- Money (category STOCK_PURCHASE); reverse-stock-receipt takes a receipt back
-- once, at its own value.
--
-- Table conventions as in 0054_stock_parts: composite tenant FKs, RLS with
-- FORCE, explicit grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file.

CREATE TABLE IF NOT EXISTS "stock_buckets" (
	"workspace_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"qty_on_hand" bigint DEFAULT 0 NOT NULL,
	"total_value_minor" bigint DEFAULT 0 NOT NULL,
	"last_unit_cost_minor" bigint DEFAULT 0 NOT NULL,
	"currency" char(3) DEFAULT 'XAF' NOT NULL,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_buckets_workspace_id_item_id_location_id_pk" PRIMARY KEY("workspace_id","item_id","location_id")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "stock_movements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"movement_number" integer NOT NULL,
	"kind" text NOT NULL,
	"item_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"value_minor" bigint NOT NULL,
	"currency" char(3) DEFAULT 'XAF' NOT NULL,
	"economic_date" date NOT NULL,
	"flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"reverses_movement_id" uuid,
	"financial_entry_id" uuid,
	"asset_id" uuid,
	"work_order_id" uuid,
	"reason_code" text,
	"reason_text" text,
	"supplier_name" text,
	"warranty_start_date" date,
	"warranty_end_date" date,
	"warranty_km_limit" integer,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_buckets_workspace_id_workspaces_id_fk' AND conrelid = 'stock_buckets'::regclass) THEN
    ALTER TABLE "stock_buckets" ADD CONSTRAINT "stock_buckets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_buckets_item_id_inventory_items_id_fk' AND conrelid = 'stock_buckets'::regclass) THEN
    ALTER TABLE "stock_buckets" ADD CONSTRAINT "stock_buckets_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_buckets_location_id_stock_locations_id_fk' AND conrelid = 'stock_buckets'::regclass) THEN
    ALTER TABLE "stock_buckets" ADD CONSTRAINT "stock_buckets_location_id_stock_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_buckets_created_by_command_id_commands_id_fk' AND conrelid = 'stock_buckets'::regclass) THEN
    ALTER TABLE "stock_buckets" ADD CONSTRAINT "stock_buckets_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_workspace_id_workspaces_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_item_id_inventory_items_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_location_id_stock_locations_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_id_stock_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_reverses_movement_id_stock_movements_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reverses_movement_id_stock_movements_id_fk" FOREIGN KEY ("reverses_movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_financial_entry_id_financial_entries_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_financial_entry_id_financial_entries_id_fk" FOREIGN KEY ("financial_entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_asset_id_assets_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_work_order_id_work_orders_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_work_order_id_work_orders_id_fk" FOREIGN KEY ("work_order_id") REFERENCES "public"."work_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_created_by_command_id_commands_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_ws_id_uq" ON "stock_movements" USING btree ("workspace_id","id");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_ws_number_uq" ON "stock_movements" USING btree ("workspace_id","movement_number");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_reverses_uq" ON "stock_movements" USING btree ("workspace_id","reverses_movement_id");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "stock_movements_ws_item_date_idx" ON "stock_movements" USING btree ("workspace_id","item_id","economic_date");

--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): a movement and a bucket name a part, a
-- store, an entry, a vehicle, a work order and a command of their own
-- workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('stock_movements', 'stock_movements_ws_item_fk', 'item_id', 'inventory_items'),
      ('stock_movements', 'stock_movements_ws_location_fk', 'location_id', 'stock_locations'),
      ('stock_movements', 'stock_movements_ws_reverses_fk', 'reverses_movement_id', 'stock_movements'),
      ('stock_movements', 'stock_movements_ws_entry_fk', 'financial_entry_id', 'financial_entries'),
      ('stock_movements', 'stock_movements_ws_asset_fk', 'asset_id', 'assets'),
      ('stock_movements', 'stock_movements_ws_work_order_fk', 'work_order_id', 'work_orders'),
      ('stock_movements', 'stock_movements_ws_command_fk', 'created_by_command_id', 'commands'),
      ('stock_buckets', 'stock_buckets_ws_item_fk', 'item_id', 'inventory_items'),
      ('stock_buckets', 'stock_buckets_ws_location_fk', 'location_id', 'stock_locations'),
      ('stock_buckets', 'stock_buckets_ws_command_fk', 'created_by_command_id', 'commands')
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

-- What a row may say. The kinds and flags of @routiq/contracts; a movement
-- moves something; a receipt adds and is worth at least 0, its reversal takes
-- out and names the receipt; whole XAF only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_kind_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_kind_ck
      CHECK (kind IN ('RECEIPT', 'RECEIPT_REVERSAL', 'ISSUE', 'RETURN', 'ADJUSTMENT'));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_flags_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_flags_ck
      CHECK (flags <@ ARRAY['NEGATIVE_BALANCE']::text[]);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_quantity_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_quantity_ck
      CHECK (quantity <> 0);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_receipt_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_receipt_ck
      CHECK (
        (kind <> 'RECEIPT' OR (quantity > 0 AND value_minor >= 0 AND reverses_movement_id IS NULL))
        AND (kind <> 'RECEIPT_REVERSAL' OR (quantity < 0 AND value_minor <= 0 AND reverses_movement_id IS NOT NULL))
      );
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_warranty_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_warranty_ck
      CHECK (
        (warranty_start_date IS NULL OR warranty_end_date IS NULL OR warranty_start_date <= warranty_end_date)
        AND (warranty_km_limit IS NULL OR warranty_km_limit > 0)
      );
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_currency_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_currency_ck CHECK (currency = 'XAF');
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_buckets_currency_ck' AND conrelid = 'stock_buckets'::regclass) THEN
    ALTER TABLE stock_buckets
      ADD CONSTRAINT stock_buckets_currency_ck CHECK (currency = 'XAF');
  END IF;
END $$;
--> statement-breakpoint

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'stock_movements' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON stock_movements
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE stock_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_buckets FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'stock_buckets' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON stock_buckets
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint

-- Runtime grants (§4.4 layer 1). The ledger is append-only: read and insert,
-- never UPDATE or DELETE; a receipt is taken back by a reversal row. The
-- bucket is a cache the same command rewrites: no DELETE.
GRANT SELECT, INSERT ON stock_movements TO routiq_app;
GRANT SELECT, INSERT, UPDATE ON stock_buckets TO routiq_app;
--> statement-breakpoint

-- "Achats pour le magasin": the expense category of every receipt's invoice,
-- for every workspace (a new one gets it from provisioning/packs/core.ts), so
-- it is there whenever the vendor turns Stock on.
INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, profitability_layer, evidence_policy, active)
SELECT w.id, 'EXPENSE_CATEGORY', 'STOCK_PURCHASE', 'Achats pour le magasin', 'Store purchases', 'MAINTENANCE', 'RECEIPT_EXPECTED', true
FROM workspaces w
ON CONFLICT (workspace_id, kind, code) DO NOTHING;
--> statement-breakpoint

-- Approval defaults for the two commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts). Receiving
-- is Direction, the Administrateur and the Technicien; reversing a receipt is
-- Direction and the Administrateur. The invoice itself follows
-- record-expense's rules, evaluated inside receive-stock. Idempotent.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('receive-stock', 'DIRECTOR'), ('receive-stock', 'ADMIN'), ('receive-stock', 'TECHNICIAN'),
    ('reverse-stock-receipt', 'DIRECTOR'), ('reverse-stock-receipt', 'ADMIN')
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
