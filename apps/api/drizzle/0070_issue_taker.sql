ALTER TABLE "operational_issues" ADD COLUMN "taken_by_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "taken_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "sent_back_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "sent_back_reason" text;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "sent_back_work_order_id" uuid;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD COLUMN "sent_back_by_command_id" uuid;--> statement-breakpoint
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_taken_by_principal_id_principals_id_fk" FOREIGN KEY ("taken_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint

-- Who is on a reported problem (#885), and since when: one without the other
-- says nothing.
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_taken_ck"
  CHECK (("taken_by_principal_id" IS NULL) = ("taken_at" IS NULL));

--> statement-breakpoint

-- Composite tenant FK (§4.4 layer 3): whoever takes a problem belongs to its company.
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_ws_taken_by_fk"
  FOREIGN KEY ("workspace_id", "taken_by_principal_id") REFERENCES "memberships"("workspace_id", "principal_id");

--> statement-breakpoint

-- The last time its repair was sent back (#764, #885): the four facts come
-- together, and name an order and a command of the same workspace.
ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_sent_back_ck"
  CHECK (num_nonnulls("sent_back_at", "sent_back_reason", "sent_back_work_order_id", "sent_back_by_command_id") IN (0, 4));

--> statement-breakpoint

ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_ws_sent_back_order_fk"
  FOREIGN KEY ("workspace_id", "sent_back_work_order_id") REFERENCES "work_orders"("workspace_id", "id");

--> statement-breakpoint

ALTER TABLE "operational_issues" ADD CONSTRAINT "operational_issues_ws_sent_back_command_fk"
  FOREIGN KEY ("workspace_id", "sent_back_by_command_id") REFERENCES "commands"("workspace_id", "id");

--> statement-breakpoint

-- Saying who is on it and sending its repair back write these columns and
-- nothing else of the report, so the grant stays column-level, as in 0027 and
-- 0044.
GRANT UPDATE (
  taken_by_principal_id, taken_at,
  sent_back_at, sent_back_reason, sent_back_work_order_id, sent_back_by_command_id
) ON operational_issues TO routiq_app;

--> statement-breakpoint

-- Approval defaults for the two new commands, for workspaces that predate them
-- (a new workspace gets the same rows from provisioning/packs/core.ts). No
-- matching rule means APPROVAL_REQUIRED, which would 403 every tap. Idempotent:
-- NOT EXISTS per workspace, command and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, r.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('take-issue', 'DIRECTOR'), ('take-issue', 'ADMIN'), ('take-issue', 'TECHNICIAN'),
    ('report-repair-not-fixed', 'DIRECTOR'), ('report-repair-not-fixed', 'ADMIN'),
    ('report-repair-not-fixed', 'DRIVER')
) AS r(command_type, required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = r.command_type
    AND ar.required_role = r.required_role
);
