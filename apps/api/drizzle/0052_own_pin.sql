-- A member chooses their own PIN at first sign-in and after an Administrator's
-- reset (owner decision 2026-12-14). Existing credentials start false: those
-- members have signed in already, and forcing them now would lock the pilots
-- out mid-shift. Only PINs set from here on carry the flag.
ALTER TABLE "credentials" ADD COLUMN IF NOT EXISTS "pin_change_required" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- Every member may change their own PIN (change-my-pin). The handler reads
-- whose PIN from the session, so the rule is one wildcard row per role. A new
-- workspace gets the same rows from provisioning/packs/core.ts; this gives them
-- to workspaces provisioned before. Without them the command would meet
-- APPROVAL_REQUIRED for every member of an existing workspace.
-- Idempotent: NOT EXISTS per workspace, command and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'change-my-pin', NULL, NULL, NULL, NULL, r.role
FROM workspaces w
CROSS JOIN (
  VALUES ('DIRECTOR'), ('ADMIN'), ('FINANCE'), ('CASHIER'), ('TECHNICIAN'), ('DRIVER')
) AS r(role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'change-my-pin'
    AND ar.required_role = r.role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
    AND ar.amount_min_minor IS NULL
    AND ar.amount_max_minor IS NULL
);
