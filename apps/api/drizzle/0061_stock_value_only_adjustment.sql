-- A receipt reversal can leave an empty bin with value. Only an approved
-- count can transfer that value out of the store without moving a unit.
ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_quantity_ck,
  ADD CONSTRAINT stock_movements_quantity_ck CHECK (
    quantity <> 0 OR (
      kind = 'ADJUSTMENT' AND value_minor <> 0 AND financial_entry_id IS NOT NULL
      AND reason_code IS NOT DISTINCT FROM 'VALUE_CORRECTION'
    )
  );
--> statement-breakpoint
ALTER TABLE stock_counts
  DROP CONSTRAINT IF EXISTS stock_counts_values_ck,
  ADD CONSTRAINT stock_counts_values_ck
      CHECK (
        status IN ('SUBMITTED', 'APPROVED', 'REJECTED')
        AND (reason_code IS NULL OR (reason_code = 'VALUE_CORRECTION' AND counted_quantity = 0 AND system_quantity = 0)
          OR reason_code IN ('DAMAGED', 'LOST', 'FOUND', 'ENTRY_ERROR', 'OTHER'))
        AND counted_quantity >= 0
        AND (counted_quantity = system_quantity OR reason_code IS NOT NULL)
        AND (reason_code IS DISTINCT FROM 'OTHER' OR reason_text IS NOT NULL)
        AND (status = 'SUBMITTED' OR decided_at IS NOT NULL)
        AND (status <> 'REJECTED' OR (rejected_reason IS NOT NULL AND decided_by_principal_id IS NOT NULL))
        AND (status = 'APPROVED' OR adjustment_movement_id IS NULL)
      );
