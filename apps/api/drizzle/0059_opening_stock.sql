-- Opening stock (docs/specs/stock.md, owner decision 2026-12-15 on Proposed 4).
-- Parts already on the shelf at go-live enter through record-opening-stock: a
-- RECEIPT movement with a price, marked reason_code 'OPENING_STOCK', and no
-- entry in Money (the money was spent before ROUTIQ). No column changes: the
-- mark lives in the existing reason_code column.

-- An opening receipt names no invoice and no supplier; any other receipt
-- carries no reason. A receipt reversal keeps its own reason (reverse-entry's
-- list), so this says nothing about RECEIPT_REVERSAL rows.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conname = 'stock_movements_opening_ck' AND conrelid = 'stock_movements'::regclass) THEN
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_opening_ck
      CHECK (
        kind <> 'RECEIPT'
        OR reason_code IS NULL
        OR (reason_code = 'OPENING_STOCK' AND financial_entry_id IS NULL AND supplier_name IS NULL)
      );
  END IF;
END $$;
--> statement-breakpoint

-- Approval defaults for the command, for workspaces that predate it (a new
-- workspace gets the same rows from provisioning/packs/core.ts): recording
-- opening stock is Direction's and the Administrateur's, with no band.
-- Idempotent.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('record-opening-stock', 'DIRECTOR'), ('record-opening-stock', 'ADMIN')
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
