-- A person's own dashboards (#770): a name and rows of widgets, saved by
-- save-my-dashboard and read back by GET /v1/dashboards/mine. The owner is the
-- member who saved it. remove-my-dashboard stamps removed_at; the row stays.
--
-- Table conventions as in 0050: composite tenant FKs, RLS with FORCE, explicit
-- grants. Every statement is idempotent, so migration-replay.test.ts can
-- re-apply the file if it is ever renumbered.

CREATE TABLE IF NOT EXISTS "dashboards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rows" jsonb NOT NULL,
	"removed_at" timestamp with time zone,
	"created_by_command_id" uuid NOT NULL,
	"updated_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);

--> statement-breakpoint

-- Single-column FKs, as drizzle-kit derives them from schema.ts; the composite
-- tenant FKs below subsume them, and both are kept so the database matches the
-- generated snapshot.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_workspace_id_workspaces_id_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_owner_principal_id_principals_id_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_created_by_command_id_commands_id_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_updated_by_command_id_commands_id_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE "dashboards" ADD CONSTRAINT "dashboards_updated_by_command_id_commands_id_fk" FOREIGN KEY ("updated_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "dashboards_ws_id_uq" ON "dashboards" USING btree ("workspace_id","id");

--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "dashboards_ws_owner_idx" ON "dashboards" USING btree ("workspace_id","owner_principal_id","created_at");

--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): the owner is a member of the same
-- workspace, and the commands are the workspace's own.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_ws_owner_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE dashboards
      ADD CONSTRAINT dashboards_ws_owner_fk
      FOREIGN KEY (workspace_id, owner_principal_id) REFERENCES memberships(workspace_id, principal_id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_ws_created_by_command_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE dashboards
      ADD CONSTRAINT dashboards_ws_created_by_command_fk
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_ws_updated_by_command_fk'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE dashboards
      ADD CONSTRAINT dashboards_ws_updated_by_command_fk
      FOREIGN KEY (workspace_id, updated_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

-- The shape save-my-dashboard checks (dashboardRows in @routiq/contracts), kept
-- loose here: a non-empty array, and a name of 1 to 40 characters.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboards_shape_ck'
      AND conrelid = 'dashboards'::regclass
  ) THEN
    ALTER TABLE dashboards
      ADD CONSTRAINT dashboards_shape_ck
      CHECK (jsonb_typeof(rows) = 'array' AND jsonb_array_length(rows) BETWEEN 1 AND 12
        AND char_length(name) BETWEEN 1 AND 40);
  END IF;
END $$;

--> statement-breakpoint

ALTER TABLE dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboards FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'dashboards'
      AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON dashboards
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;

--> statement-breakpoint

-- Runtime grants (§4.4 layer 1): read, save a new one, save over it or mark it
-- removed. Never deleted.
GRANT SELECT, INSERT, UPDATE ON dashboards TO routiq_app;

--> statement-breakpoint

-- Approval defaults for the two commands, for workspaces that predate them (a
-- new workspace gets the same rows from provisioning/packs/core.ts): the
-- ledger readers, who see the Dashboard's Overview, run both on their own
-- dashboards. Without them the commands would meet APPROVAL_REQUIRED.
-- Idempotent: NOT EXISTS per workspace, command and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, c.command_type, NULL, NULL, NULL, NULL, r.role
FROM workspaces w
CROSS JOIN (VALUES ('save-my-dashboard'), ('remove-my-dashboard')) AS c(command_type)
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN'), ('FINANCE')) AS r(role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = c.command_type
    AND ar.required_role = r.role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
    AND ar.amount_min_minor IS NULL
    AND ar.amount_max_minor IS NULL
);
