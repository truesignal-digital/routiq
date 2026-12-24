-- A work order above 100 000 FCFA waits for a Director or an Administrator
-- (owner decision 2026-12-24). provisioning/packs/core.ts gives a new workspace
-- the same rules; this gives them to the workspaces that already exist.
--
-- A workspace with an amount on any create-work-order rule, whatever its branch
-- or category, has set its own limit and is left alone. In the others the
-- unfiltered, unbounded rule of ADMIN and TECHNICIAN is bounded in place, never
-- deleted, because a command receipt may cite it (commands.approval_rule_id is
-- an FK). DIRECTOR keeps its unbounded rule and takes the band beside it: the
-- band is the more specific rule wherever it matches, so without a row on it
-- Direction would wait for its own small orders.
--
-- One statement, so both writes see the rules as they were; run again it finds
-- the band it wrote and does nothing. complete-work-order is not touched.

WITH unlimited AS (
  SELECT r.id, r.workspace_id, r.required_role
  FROM approval_rules r
  WHERE r.command_type = 'create-work-order'
    AND r.required_role IN ('DIRECTOR', 'ADMIN', 'TECHNICIAN')
    AND r.category_code IS NULL
    AND r.branch_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM approval_rules own
      WHERE own.workspace_id = r.workspace_id
        AND own.command_type = 'create-work-order'
        AND (own.amount_min_minor IS NOT NULL OR own.amount_max_minor IS NOT NULL)
    )
), bounded AS (
  UPDATE approval_rules r
  SET amount_max_minor = 100000,
      row_version = r.row_version + 1
  FROM unlimited u
  WHERE r.id = u.id
    AND u.required_role <> 'DIRECTOR'
)
INSERT INTO approval_rules (workspace_id, command_type, amount_max_minor, required_role)
SELECT DISTINCT u.workspace_id, 'create-work-order', 100000, 'DIRECTOR'
FROM unlimited u
WHERE u.required_role = 'DIRECTOR';
