ALTER TABLE "operational_issues" ADD COLUMN "taken_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "taken_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_taken_by_principal_id_principals_id_fk" FOREIGN KEY ("taken_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- Who is on a reported problem (#885), and since when: one without the other
-- says nothing.
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_taken_ck"
  CHECK (("taken_by_principal_id" IS NULL) = ("taken_at" IS NULL));

--> statement-breakpoint

-- take-issue writes these two columns and nothing else of the report, so the
-- grant stays column-level, as in 0027 and 0044.
GRANT UPDATE (taken_by_principal_id, taken_at) ON operational_issues TO routiq_app;

--> statement-breakpoint

-- Approval defaults for take-issue, for workspaces that predate it (a new
-- workspace gets the same rows from provisioning/packs/core.ts). No matching
-- rule means APPROVAL_REQUIRED, which would 403 every tap. Idempotent: NOT
-- EXISTS per workspace and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'take-issue', NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES ('DIRECTOR'), ('ADMIN'), ('TECHNICIAN')
) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'take-issue'
    AND ar.required_role = r.required_role
);
