-- Vehicle warranties (#767): a supplier's cover on one vehicle, by date and,
-- where agreed, by odometer. Append-only: a correction or an early end
-- (end_reason) is a new row that supersedes the one before it.
--
-- Table conventions as in 0064: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file.

CREATE TABLE IF NOT EXISTS "vehicle_warranties" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"km_limit" integer,
	"supplier_id" uuid NOT NULL,
	"supplier_name" text NOT NULL,
	"note" text,
	"end_reason" text,
	"supersedes_warranty_id" uuid,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_workspace_id_workspaces_id_fk' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE "vehicle_warranties" ADD CONSTRAINT "vehicle_warranties_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_asset_id_assets_id_fk' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE "vehicle_warranties" ADD CONSTRAINT "vehicle_warranties_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_supplier_id_parties_id_fk' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE "vehicle_warranties" ADD CONSTRAINT "vehicle_warranties_supplier_id_parties_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_supersedes_warranty_id_vehicle_warranties_id_fk' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE "vehicle_warranties" ADD CONSTRAINT "vehicle_warranties_supersedes_warranty_id_vehicle_warranties_id_fk" FOREIGN KEY ("supersedes_warranty_id") REFERENCES "public"."vehicle_warranties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_created_by_command_id_commands_id_fk' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE "vehicle_warranties" ADD CONSTRAINT "vehicle_warranties_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vehicle_warranties_ws_id_uq" ON "vehicle_warranties" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "vehicle_warranties_supersedes_uq" ON "vehicle_warranties" USING btree ("workspace_id","supersedes_warranty_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "vehicle_warranties_ws_asset_idx" ON "vehicle_warranties" USING btree ("workspace_id","asset_id");
--> statement-breakpoint
-- Composite tenant FKs (§4.4 layer 3): a warranty names a vehicle, a supplier,
-- an earlier version and a command of its own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('vehicle_warranties', 'vehicle_warranties_ws_asset_fk', 'asset_id', 'assets'),
      ('vehicle_warranties', 'vehicle_warranties_ws_supplier_fk', 'supplier_id', 'parties'),
      ('vehicle_warranties', 'vehicle_warranties_ws_supersedes_fk', 'supersedes_warranty_id', 'vehicle_warranties'),
      ('vehicle_warranties', 'vehicle_warranties_ws_command_fk', 'created_by_command_id', 'commands')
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
-- Only a row that replaces another can say the cover ended early.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'vehicle_warranties_values_ck' AND conrelid = 'vehicle_warranties'::regclass) THEN
    ALTER TABLE vehicle_warranties
      ADD CONSTRAINT vehicle_warranties_values_ck
      CHECK (
        end_date >= start_date
        AND (km_limit IS NULL OR km_limit > 0)
        AND (end_reason IS NULL OR supersedes_warranty_id IS NOT NULL)
      );
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE vehicle_warranties ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicle_warranties FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'vehicle_warranties' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON vehicle_warranties
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
-- Runtime grants (§4.4 layer 1): a warranty is written once and never changed.
GRANT SELECT, INSERT ON vehicle_warranties TO routiq_app;
--> statement-breakpoint
-- Approval defaults for workspaces that predate the commands (a new one gets
-- them from provisioning/packs/core.ts): a warranty is a fact, with no band.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, c.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (VALUES ('record-warranty'), ('end-warranty')) AS c(command_type)
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN'), ('FINANCE')) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = c.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
