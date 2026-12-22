-- Transfer orders (docs/specs/stock-management.md, "Transfer orders"): stock
-- asked to go from one branch's store to another's. transfer_orders holds the
-- request, the decision and the one dispatch; transfer_order_lines its parts;
-- transfer_dispatch_lines what was loaded;
-- transfer_confirmations and their lines what the destination counted;
-- transfer_settlements what became of units that never arrived.
--
-- Table conventions as in 0063: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file.

CREATE TABLE IF NOT EXISTS "transfer_confirmation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"confirmation_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"movement_id" uuid,
	"excess_qty" integer NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transfer_confirmations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"confirmed_by_principal_id" uuid NOT NULL,
	"economic_date" date NOT NULL,
	"source_entry_id" uuid,
	"destination_entry_id" uuid,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transfer_order_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"line_key" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transfer_dispatch_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"movement_id" uuid,
	"excess_qty" integer NOT NULL,
	"created_by_command_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transfer_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transfer_number" integer NOT NULL,
	"requester_principal_id" uuid NOT NULL,
	"source_branch_id" uuid NOT NULL,
	"source_store_id" uuid NOT NULL,
	"destination_branch_id" uuid NOT NULL,
	"destination_store_id" uuid NOT NULL,
	"approved" boolean,
	"decided_by_principal_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by_principal_id" uuid,
	"cancel_reason" text,
	"dispatched_at" timestamp with time zone,
	"dispatched_by_principal_id" uuid,
	"dispatch_date" date,
	"created_by_command_id" uuid NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transfer_settlements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"quantity" integer NOT NULL,
	"value_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"settled_by_principal_id" uuid NOT NULL,
	"economic_date" date NOT NULL,
	"movement_id" uuid,
	"entry_id" uuid,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "transfer_order_line_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_dispatch_lines_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_dispatch_lines'::regclass) THEN
    ALTER TABLE "transfer_dispatch_lines" ADD CONSTRAINT "transfer_dispatch_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_dispatch_lines_transfer_line_id_transfer_order_lines_id_fk' AND conrelid = 'transfer_dispatch_lines'::regclass) THEN
    ALTER TABLE "transfer_dispatch_lines" ADD CONSTRAINT "transfer_dispatch_lines_transfer_line_id_transfer_order_lines_id_fk" FOREIGN KEY ("transfer_line_id") REFERENCES "public"."transfer_order_lines"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_dispatch_lines_movement_id_stock_movements_id_fk' AND conrelid = 'transfer_dispatch_lines'::regclass) THEN
    ALTER TABLE "transfer_dispatch_lines" ADD CONSTRAINT "transfer_dispatch_lines_movement_id_stock_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_dispatch_lines_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_dispatch_lines'::regclass) THEN
    ALTER TABLE "transfer_dispatch_lines" ADD CONSTRAINT "transfer_dispatch_lines_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE "transfer_confirmation_lines" ADD CONSTRAINT "transfer_confirmation_lines_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE "transfer_confirmation_lines" ADD CONSTRAINT "transfer_confirmation_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_confirmation_id_transfer_confirmations_id_fk' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE "transfer_confirmation_lines" ADD CONSTRAINT "transfer_confirmation_lines_confirmation_id_transfer_confirmations_id_fk" FOREIGN KEY ("confirmation_id") REFERENCES "public"."transfer_confirmations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_transfer_line_id_transfer_order_lines_id_fk' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE "transfer_confirmation_lines" ADD CONSTRAINT "transfer_confirmation_lines_transfer_line_id_transfer_order_lines_id_fk" FOREIGN KEY ("transfer_line_id") REFERENCES "public"."transfer_order_lines"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_movement_id_stock_movements_id_fk' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE "transfer_confirmation_lines" ADD CONSTRAINT "transfer_confirmation_lines_movement_id_stock_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_transfer_id_transfer_orders_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_transfer_id_transfer_orders_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfer_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_confirmed_by_principal_id_principals_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_confirmed_by_principal_id_principals_id_fk" FOREIGN KEY ("confirmed_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_source_entry_id_financial_entries_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_source_entry_id_financial_entries_id_fk" FOREIGN KEY ("source_entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_destination_entry_id_financial_entries_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_destination_entry_id_financial_entries_id_fk" FOREIGN KEY ("destination_entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmations_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_confirmations'::regclass) THEN
    ALTER TABLE "transfer_confirmations" ADD CONSTRAINT "transfer_confirmations_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_order_lines_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_order_lines'::regclass) THEN
    ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_order_lines_transfer_id_transfer_orders_id_fk' AND conrelid = 'transfer_order_lines'::regclass) THEN
    ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_transfer_id_transfer_orders_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfer_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_order_lines_item_id_inventory_items_id_fk' AND conrelid = 'transfer_order_lines'::regclass) THEN
    ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_item_id_inventory_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."inventory_items"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_order_lines_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_order_lines'::regclass) THEN
    ALTER TABLE "transfer_order_lines" ADD CONSTRAINT "transfer_order_lines_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_requester_principal_id_principals_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_requester_principal_id_principals_id_fk" FOREIGN KEY ("requester_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_source_branch_id_branches_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_source_branch_id_branches_id_fk" FOREIGN KEY ("source_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_source_store_id_stock_locations_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_source_store_id_stock_locations_id_fk" FOREIGN KEY ("source_store_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_destination_branch_id_branches_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_destination_branch_id_branches_id_fk" FOREIGN KEY ("destination_branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_destination_store_id_stock_locations_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_destination_store_id_stock_locations_id_fk" FOREIGN KEY ("destination_store_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_decided_by_principal_id_principals_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_decided_by_principal_id_principals_id_fk" FOREIGN KEY ("decided_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_cancelled_by_principal_id_principals_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_cancelled_by_principal_id_principals_id_fk" FOREIGN KEY ("cancelled_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_dispatched_by_principal_id_principals_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_dispatched_by_principal_id_principals_id_fk" FOREIGN KEY ("dispatched_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE "transfer_orders" ADD CONSTRAINT "transfer_orders_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_workspace_id_workspaces_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_transfer_id_transfer_orders_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_transfer_id_transfer_orders_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."transfer_orders"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_transfer_line_id_transfer_order_lines_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_transfer_line_id_transfer_order_lines_id_fk" FOREIGN KEY ("transfer_line_id") REFERENCES "public"."transfer_order_lines"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_settled_by_principal_id_principals_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_settled_by_principal_id_principals_id_fk" FOREIGN KEY ("settled_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_movement_id_stock_movements_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_movement_id_stock_movements_id_fk" FOREIGN KEY ("movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_entry_id_financial_entries_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_entry_id_financial_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."financial_entries"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_created_by_command_id_commands_id_fk' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE "transfer_settlements" ADD CONSTRAINT "transfer_settlements_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_confirmation_lines_ws_id_uq" ON "transfer_confirmation_lines" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_confirmation_lines_line_uq" ON "transfer_confirmation_lines" USING btree ("workspace_id","confirmation_id","transfer_line_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_confirmation_lines_movement_uq" ON "transfer_confirmation_lines" USING btree ("workspace_id","movement_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_confirmations_ws_id_uq" ON "transfer_confirmations" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_confirmations_ws_transfer_idx" ON "transfer_confirmations" USING btree ("workspace_id","transfer_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_dispatch_lines_ws_id_uq" ON "transfer_dispatch_lines" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_dispatch_lines_line_uq" ON "transfer_dispatch_lines" USING btree ("workspace_id","transfer_line_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_dispatch_lines_movement_uq" ON "transfer_dispatch_lines" USING btree ("workspace_id","movement_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_order_lines_ws_id_uq" ON "transfer_order_lines" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_order_lines_transfer_key_uq" ON "transfer_order_lines" USING btree ("workspace_id","transfer_id","line_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_order_lines_ws_item_idx" ON "transfer_order_lines" USING btree ("workspace_id","item_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_orders_ws_id_uq" ON "transfer_orders" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_orders_ws_number_uq" ON "transfer_orders" USING btree ("workspace_id","transfer_number");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_orders_ws_created_idx" ON "transfer_orders" USING btree ("workspace_id","created_at","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_orders_ws_source_idx" ON "transfer_orders" USING btree ("workspace_id","source_branch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_orders_ws_destination_idx" ON "transfer_orders" USING btree ("workspace_id","destination_branch_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "transfer_settlements_ws_id_uq" ON "transfer_settlements" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transfer_settlements_ws_transfer_idx" ON "transfer_settlements" USING btree ("workspace_id","transfer_id","created_at");
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_transfer_order_line_id_transfer_order_lines_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_transfer_order_line_id_transfer_order_lines_id_fk" FOREIGN KEY ("transfer_order_line_id") REFERENCES "public"."transfer_order_lines"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_transfer_out_uq" ON "stock_movements" USING btree ("workspace_id","transfer_order_line_id") WHERE "stock_movements"."kind" = 'TRANSFER_OUT';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_ws_transfer_line_idx" ON "stock_movements" USING btree ("workspace_id","transfer_order_line_id");
--> statement-breakpoint
-- Composite tenant FKs (§4.4 layer 3): a transfer names branches, stores,
-- parts, movements, entries and a command of its own workspace only.
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN
    SELECT * FROM (VALUES
      ('transfer_orders', 'transfer_orders_ws_source_branch_fk', 'source_branch_id', 'branches'),
      ('transfer_orders', 'transfer_orders_ws_source_store_fk', 'source_store_id', 'stock_locations'),
      ('transfer_orders', 'transfer_orders_ws_destination_branch_fk', 'destination_branch_id', 'branches'),
      ('transfer_orders', 'transfer_orders_ws_destination_store_fk', 'destination_store_id', 'stock_locations'),
      ('transfer_orders', 'transfer_orders_ws_command_fk', 'created_by_command_id', 'commands'),
      ('transfer_order_lines', 'transfer_order_lines_ws_transfer_fk', 'transfer_id', 'transfer_orders'),
      ('transfer_order_lines', 'transfer_order_lines_ws_item_fk', 'item_id', 'inventory_items'),
      ('transfer_order_lines', 'transfer_order_lines_ws_command_fk', 'created_by_command_id', 'commands'),
      ('transfer_dispatch_lines', 'transfer_dispatch_lines_ws_line_fk', 'transfer_line_id', 'transfer_order_lines'),
      ('transfer_dispatch_lines', 'transfer_dispatch_lines_ws_movement_fk', 'movement_id', 'stock_movements'),
      ('transfer_dispatch_lines', 'transfer_dispatch_lines_ws_command_fk', 'created_by_command_id', 'commands'),
      ('transfer_confirmations', 'transfer_confirmations_ws_transfer_fk', 'transfer_id', 'transfer_orders'),
      ('transfer_confirmations', 'transfer_confirmations_ws_source_entry_fk', 'source_entry_id', 'financial_entries'),
      ('transfer_confirmations', 'transfer_confirmations_ws_destination_entry_fk', 'destination_entry_id', 'financial_entries'),
      ('transfer_confirmations', 'transfer_confirmations_ws_command_fk', 'created_by_command_id', 'commands'),
      ('transfer_confirmation_lines', 'transfer_confirmation_lines_ws_confirmation_fk', 'confirmation_id', 'transfer_confirmations'),
      ('transfer_confirmation_lines', 'transfer_confirmation_lines_ws_line_fk', 'transfer_line_id', 'transfer_order_lines'),
      ('transfer_confirmation_lines', 'transfer_confirmation_lines_ws_movement_fk', 'movement_id', 'stock_movements'),
      ('transfer_confirmation_lines', 'transfer_confirmation_lines_ws_command_fk', 'created_by_command_id', 'commands'),
      ('transfer_settlements', 'transfer_settlements_ws_transfer_fk', 'transfer_id', 'transfer_orders'),
      ('transfer_settlements', 'transfer_settlements_ws_line_fk', 'transfer_line_id', 'transfer_order_lines'),
      ('transfer_settlements', 'transfer_settlements_ws_movement_fk', 'movement_id', 'stock_movements'),
      ('transfer_settlements', 'transfer_settlements_ws_entry_fk', 'entry_id', 'financial_entries'),
      ('transfer_settlements', 'transfer_settlements_ws_command_fk', 'created_by_command_id', 'commands'),
      ('stock_movements', 'stock_movements_ws_transfer_line_fk', 'transfer_order_line_id', 'transfer_order_lines')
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
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_stores_ck' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE transfer_orders
      ADD CONSTRAINT transfer_orders_stores_ck
      CHECK (source_store_id <> destination_store_id AND source_branch_id <> destination_branch_id);
  END IF;
END $$;
--> statement-breakpoint
-- Nobody decides their own request, nothing leaves unapproved, and what left is not cancelled.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_state_ck' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE transfer_orders
      ADD CONSTRAINT transfer_orders_state_ck
      CHECK (
        transfer_number > 0
        AND (approved IS NULL) = (decided_at IS NULL)
        AND (approved IS NULL) = (decided_by_principal_id IS NULL)
        AND (approved IS DISTINCT FROM false OR decision_note IS NOT NULL)
        AND (cancelled_at IS NULL) = (cancelled_by_principal_id IS NULL)
        AND (cancelled_at IS NULL) = (cancel_reason IS NULL)
        AND (dispatched_at IS NULL) = (dispatched_by_principal_id IS NULL)
        AND (dispatched_at IS NULL) = (dispatch_date IS NULL)
        AND (dispatched_at IS NULL OR (approved IS TRUE AND cancelled_at IS NULL))
        AND (cancelled_at IS NULL OR approved IS DISTINCT FROM false)
      );
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_orders_second_person_ck' AND conrelid = 'transfer_orders'::regclass) THEN
    ALTER TABLE transfer_orders
      ADD CONSTRAINT transfer_orders_second_person_ck
      CHECK (decided_by_principal_id <> requester_principal_id);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_order_lines_values_ck' AND conrelid = 'transfer_order_lines'::regclass) THEN
    ALTER TABLE transfer_order_lines
      ADD CONSTRAINT transfer_order_lines_values_ck
      CHECK (line_no > 0 AND quantity > 0);
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_dispatch_lines_values_ck' AND conrelid = 'transfer_dispatch_lines'::regclass) THEN
    ALTER TABLE transfer_dispatch_lines
      ADD CONSTRAINT transfer_dispatch_lines_values_ck
      CHECK (excess_qty >= 0 AND (movement_id IS NOT NULL OR excess_qty > 0));
  END IF;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_confirmation_lines_values_ck' AND conrelid = 'transfer_confirmation_lines'::regclass) THEN
    ALTER TABLE transfer_confirmation_lines
      ADD CONSTRAINT transfer_confirmation_lines_values_ck
      CHECK (excess_qty >= 0 AND (movement_id IS NOT NULL OR excess_qty > 0));
  END IF;
END $$;
--> statement-breakpoint
-- Units back at the source have a movement; a loss worth something has an entry.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'transfer_settlements_values_ck' AND conrelid = 'transfer_settlements'::regclass) THEN
    ALTER TABLE transfer_settlements
      ADD CONSTRAINT transfer_settlements_values_ck
      CHECK (
        outcome IN ('BACK_AT_SOURCE', 'LOST', 'DAMAGED') AND quantity > 0 AND value_minor >= 0
        AND (outcome = 'BACK_AT_SOURCE') = (movement_id IS NOT NULL)
        AND (entry_id IS NULL) = (outcome = 'BACK_AT_SOURCE' OR value_minor = 0)
      );
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_kind_ck,
  ADD CONSTRAINT stock_movements_kind_ck
  CHECK (kind IN ('RECEIPT', 'RECEIPT_REVERSAL', 'ISSUE', 'RETURN', 'ADJUSTMENT', 'TRANSFER_OUT', 'TRANSFER_IN'));
--> statement-breakpoint
-- A transfer movement names its line, and no other movement does.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_transfer_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_transfer_ck
      CHECK (
        (kind IN ('TRANSFER_OUT', 'TRANSFER_IN')) = (transfer_order_line_id IS NOT NULL)
        AND (kind <> 'TRANSFER_OUT' OR (quantity < 0 AND value_minor <= 0))
        AND (kind <> 'TRANSFER_IN' OR (quantity > 0 AND value_minor >= 0))
      );
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_orders FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_orders' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_orders
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_order_lines FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_order_lines' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_order_lines
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_dispatch_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_dispatch_lines FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_dispatch_lines' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_dispatch_lines
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_confirmations FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_confirmations' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_confirmations
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_confirmation_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_confirmation_lines FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_confirmation_lines' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_confirmation_lines
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE transfer_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE transfer_settlements FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'transfer_settlements' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON transfer_settlements
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;
--> statement-breakpoint
-- Runtime grants (§4.4 layer 1): a decision, a cancellation and the dispatch
-- update the transfer; what was asked, loaded, counted or settled is written
-- once.
GRANT SELECT, INSERT, UPDATE ON transfer_orders TO routiq_app;
GRANT SELECT, INSERT ON transfer_order_lines, transfer_dispatch_lines, transfer_confirmations, transfer_confirmation_lines, transfer_settlements TO routiq_app;
--> statement-breakpoint
-- Store value that went from one branch to another, for workspaces that predate
-- it (a new one gets it from provisioning/packs/core.ts).
INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, profitability_layer, evidence_policy, active)
SELECT w.id, 'EXPENSE_CATEGORY', 'STOCK_TRANSFER', 'Transferts de stock entre agences', 'Stock transfers between branches', 'MAINTENANCE', 'NO_RECEIPT_EXPECTED', true
FROM workspaces w
ON CONFLICT (workspace_id, kind, code) DO NOTHING;
--> statement-breakpoint
-- Approval defaults, as in 0063. The band of submit-transfer-order runs from 1
-- down to 0, which no amount meets: every transfer waits for a second person.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, r.amount_min_minor, r.amount_max_minor, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('submit-transfer-order', 'DIRECTOR', 1::bigint, 0::bigint),
    ('submit-transfer-order', 'ADMIN', 1, 0),
    ('submit-transfer-order', 'TECHNICIAN', 1, 0),
    ('approve-transfer-order', 'DIRECTOR', NULL, NULL),
    ('approve-transfer-order', 'ADMIN', NULL, NULL),
    ('reject-transfer-order', 'DIRECTOR', NULL, NULL),
    ('reject-transfer-order', 'ADMIN', NULL, NULL),
    ('settle-transfer-discrepancy', 'DIRECTOR', NULL, NULL),
    ('settle-transfer-discrepancy', 'ADMIN', NULL, NULL),
    ('cancel-transfer-order', 'DIRECTOR', NULL, NULL),
    ('cancel-transfer-order', 'ADMIN', NULL, NULL),
    ('cancel-transfer-order', 'TECHNICIAN', NULL, NULL),
    ('dispatch-transfer', 'DIRECTOR', NULL, NULL),
    ('dispatch-transfer', 'ADMIN', NULL, NULL),
    ('dispatch-transfer', 'TECHNICIAN', NULL, NULL),
    ('confirm-transfer-arrival', 'DIRECTOR', NULL, NULL),
    ('confirm-transfer-arrival', 'ADMIN', NULL, NULL),
    ('confirm-transfer-arrival', 'TECHNICIAN', NULL, NULL)
) AS r(command_type, required_role, amount_min_minor, amount_max_minor)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = r.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
