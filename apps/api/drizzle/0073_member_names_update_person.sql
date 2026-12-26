-- A member's name can be corrected from the Users screen (#887):
-- update-member-role.v3 writes principals.display_name. 0030 revoked UPDATE on
-- principals; this gives back that one column and nothing else.
GRANT UPDATE (display_name) ON principals TO routiq_app;

--> statement-breakpoint

-- Approval defaults for update-person (#887), for workspaces that predate it (a
-- new workspace gets the same rows from provisioning/packs/core.ts). No matching
-- rule means APPROVAL_REQUIRED, which would 403 every correction. Idempotent:
-- NOT EXISTS per workspace and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'update-person', NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES ('DIRECTOR'), ('ADMIN')
) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'update-person'
    AND ar.required_role = r.required_role
);
