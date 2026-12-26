-- The supplier a stock receipt was picked from (#754, ADR-0016):
-- `stock_movements.party_id`, written by receive-stock v2 beside the supplier's
-- name at that moment. Receipts already recorded, and v1's, keep their typed
-- `supplier_name` with `party_id` null: nothing is matched by name.
--
-- The table's grants cover the column. Every statement is idempotent, so
-- migration-replay.test.ts can re-apply the file if it is ever renumbered.

ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "party_id" uuid;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_party_id_parties_id_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_party_id_parties_id_fk" FOREIGN KEY ("party_id") REFERENCES "public"."parties"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
--> statement-breakpoint
-- Composite tenant FK (§4.4 layer 3): a receipt names a supplier of its own
-- workspace.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_ws_party_fk' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_ws_party_fk
      FOREIGN KEY (workspace_id, party_id) REFERENCES parties(workspace_id, id);
  END IF;
END $$;
--> statement-breakpoint
-- A picked supplier always leaves its name on the row. With
-- stock_movements_opening_ck, opening stock therefore names no supplier at all.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_party_named_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_party_named_ck
      CHECK (party_id IS NULL OR supplier_name IS NOT NULL);
  END IF;
END $$;
