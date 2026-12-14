-- Stock, slice 2 (docs/specs/stock.md, #753): magasins and parts (articles),
-- with create-inventory-item and update-inventory-item.
--
-- Table conventions as in 0050: composite tenant FKs so a cross-tenant
-- reference is structurally impossible, RLS with FORCE, explicit grants.
-- Every statement is idempotent, so migration-replay.test.ts can re-apply the
-- file.

CREATE TABLE IF NOT EXISTS "inventory_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"name_key" text NOT NULL,
	"category_id" uuid,
	"unit" text NOT NULL,
	"minimum_quantity" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stock_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_command_id" uuid,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

-- Single-column FKs, as drizzle-kit derives them from schema.ts; the composite
-- tenant FKs below subsume them, and both are kept so the database matches the
-- generated snapshot.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_workspace_id_workspaces_id_fk' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_category_id_categories_id_fk' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_created_by_command_id_commands_id_fk' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_locations_workspace_id_workspaces_id_fk' AND conrelid = 'stock_locations'::regclass) THEN
    ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_locations_branch_id_branches_id_fk' AND conrelid = 'stock_locations'::regclass) THEN
    ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_locations_created_by_command_id_commands_id_fk' AND conrelid = 'stock_locations'::regclass) THEN
    ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_ws_id_uq" ON "inventory_items" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_ws_name_key_uq" ON "inventory_items" USING btree ("workspace_id","name_key");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_locations_ws_id_uq" ON "stock_locations" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_locations_ws_branch_default_uq" ON "stock_locations" USING btree ("workspace_id","branch_id") WHERE "stock_locations"."is_default";
--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): a part names a category and a command
-- of its own workspace only; a magasin a branch and a command of its own.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_ws_category_fk' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_ws_category_fk
      FOREIGN KEY (workspace_id, category_id) REFERENCES categories(workspace_id, id);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_ws_command_fk' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_ws_command_fk
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_locations_ws_branch_fk' AND conrelid = 'stock_locations'::regclass) THEN
    ALTER TABLE stock_locations
      ADD CONSTRAINT stock_locations_ws_branch_fk
      FOREIGN KEY (workspace_id, branch_id) REFERENCES branches(workspace_id, id);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_locations_ws_command_fk' AND conrelid = 'stock_locations'::regclass) THEN
    ALTER TABLE stock_locations
      ADD CONSTRAINT stock_locations_ws_command_fk
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;
--> statement-breakpoint

-- The six units of INVENTORY_UNITS in @routiq/contracts, a minimum that is
-- never negative, and names that are never blank.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_unit_ck' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_unit_ck
      CHECK (unit IN ('PIECE', 'SET', 'LITRE', 'KG', 'METRE', 'PAIR'));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_minimum_ck' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_minimum_ck
      CHECK (minimum_quantity IS NULL OR minimum_quantity >= 0);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'inventory_items_name_ck' AND conrelid = 'inventory_items'::regclass) THEN
    ALTER TABLE inventory_items
      ADD CONSTRAINT inventory_items_name_ck
      CHECK (btrim(name) <> '' AND name_key <> '');
  END IF;
END $$;
--> statement-breakpoint

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_items FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'inventory_items' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON inventory_items
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE stock_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_locations FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'stock_locations' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON stock_locations
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint

-- Runtime grants (§4.4 layer 1): read, create, edit. No DELETE: a part or a
-- magasin is deactivated, never deleted, so its history keeps resolving.
GRANT SELECT, INSERT, UPDATE ON inventory_items TO routiq_app;
GRANT SELECT, INSERT, UPDATE ON stock_locations TO routiq_app;
--> statement-breakpoint

-- The default magasin of every branch of a workspace that already has Stock
-- on. Later branches, and workspaces the vendor turns Stock on for, get theirs
-- from the first command that needs it (ensureDefaultStockLocation).
INSERT INTO stock_locations (workspace_id, branch_id, name, is_default)
SELECT b.workspace_id, b.id, 'Magasin principal', true
FROM branches b
JOIN workspace_modules m
  ON m.workspace_id = b.workspace_id AND m.module_code = 'INVENTORY' AND m.enabled
WHERE NOT EXISTS (
  SELECT 1 FROM stock_locations s
  WHERE s.workspace_id = b.workspace_id AND s.branch_id = b.id AND s.is_default
);
--> statement-breakpoint

-- Approval defaults for the two commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts). No
-- matching rule means APPROVAL_REQUIRED. Creating a part is Direction, the
-- Administrateur and the Technicien; editing one is Direction and the
-- Administrateur. Idempotent: NOT EXISTS per workspace, command and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('create-inventory-item', 'DIRECTOR'), ('create-inventory-item', 'ADMIN'),
    ('create-inventory-item', 'TECHNICIAN'),
    ('update-inventory-item', 'DIRECTOR'), ('update-inventory-item', 'ADMIN')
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
