-- The bell (#756): what ROUTIQ tells one person, one row per member, event,
-- record and moment. Written in the transaction of the command that caused it,
-- so a refused or failed command leaves no row.
--
-- The runtime role may insert a notice, stamp it read or settled, and move it
-- with its vehicle to another branch; what it said and whom it told never
-- change. Table conventions as in 0039: composite tenant FKs, RLS with FORCE,
-- explicit grants, every statement idempotent.

CREATE TABLE IF NOT EXISTS "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"event" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"moment" text NOT NULL,
	"facts" jsonb NOT NULL,
	"created_by_command_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"settled_at" timestamp with time zone
);

--> statement-breakpoint

-- Single-column FKs, as drizzle-kit derives them from schema.ts, so the database
-- matches the generated snapshot; the composite tenant FKs below subsume them.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_workspace_id_workspaces_id_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fk"
      FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_membership_id_memberships_id_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_membership_id_memberships_id_fk"
      FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_branch_id_branches_id_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_branch_id_branches_id_fk"
      FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_created_by_command_id_commands_id_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_created_by_command_id_commands_id_fk"
      FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_ws_member_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_ws_member_fk"
      FOREIGN KEY (workspace_id, membership_id) REFERENCES memberships(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_ws_branch_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_ws_branch_fk"
      FOREIGN KEY (workspace_id, branch_id) REFERENCES branches(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

-- A notice ROUTIQ writes itself has no command, which satisfies this one vacuously.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'notifications_ws_command_fk'
      AND conrelid = 'notifications'::regclass
  ) THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_ws_command_fk"
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "notifications_ws_member_event_entity_moment_uq" ON "notifications" USING btree ("workspace_id","membership_id","event","entity_id","moment");

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "notifications_ws_member_created_idx" ON "notifications" USING btree ("workspace_id","membership_id","created_at","id");

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "notifications_ws_member_unread_idx" ON "notifications" USING btree ("workspace_id","membership_id") WHERE "notifications"."read_at" is null and "notifications"."settled_at" is null;

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "notifications_ws_entity_open_idx" ON "notifications" USING btree ("workspace_id","entity_id") WHERE "notifications"."settled_at" is null;

--> statement-breakpoint

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications'
      AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON notifications
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;

--> statement-breakpoint

GRANT SELECT, INSERT ON notifications TO routiq_app;
GRANT UPDATE (read_at, settled_at, branch_id) ON notifications TO routiq_app;

--> statement-breakpoint

-- Every role marks its own notices read. Idempotent: NOT EXISTS per workspace and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'mark-notifications-read', NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES ('DIRECTOR'), ('ADMIN'), ('FINANCE'), ('CASHIER'), ('TECHNICIAN'), ('DRIVER')
) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'mark-notifications-read'
    AND ar.required_role = r.required_role
);
