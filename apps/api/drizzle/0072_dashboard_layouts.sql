-- How a person arranged the Dashboard (#883): one row per member, saved by
-- arrange-my-dashboard and read back by GET /v1/dashboards/layout. cards is
-- null once they went back to the standard dashboard.
--
-- Table conventions as in 0058: composite tenant FKs, RLS with FORCE, explicit
-- grants, every statement idempotent.

CREATE TABLE IF NOT EXISTS "dashboard_layouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_principal_id" uuid NOT NULL,
	"cards" jsonb,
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
    WHERE conname = 'dashboard_layouts_workspace_id_workspaces_id_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE "dashboard_layouts" ADD CONSTRAINT "dashboard_layouts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_owner_principal_id_principals_id_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE "dashboard_layouts" ADD CONSTRAINT "dashboard_layouts_owner_principal_id_principals_id_fk" FOREIGN KEY ("owner_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_created_by_command_id_commands_id_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE "dashboard_layouts" ADD CONSTRAINT "dashboard_layouts_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_updated_by_command_id_commands_id_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE "dashboard_layouts" ADD CONSTRAINT "dashboard_layouts_updated_by_command_id_commands_id_fk" FOREIGN KEY ("updated_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "dashboard_layouts_ws_id_uq" ON "dashboard_layouts" USING btree ("workspace_id","id");

--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "dashboard_layouts_ws_owner_uq" ON "dashboard_layouts" USING btree ("workspace_id","owner_principal_id");

--> statement-breakpoint

-- Composite tenant FKs (§4.4 layer 3): the owner is a member of the same
-- workspace, and the commands are the workspace's own.

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_ws_owner_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE dashboard_layouts
      ADD CONSTRAINT dashboard_layouts_ws_owner_fk
      FOREIGN KEY (workspace_id, owner_principal_id) REFERENCES memberships(workspace_id, principal_id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_ws_created_by_command_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE dashboard_layouts
      ADD CONSTRAINT dashboard_layouts_ws_created_by_command_fk
      FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_ws_updated_by_command_fk'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE dashboard_layouts
      ADD CONSTRAINT dashboard_layouts_ws_updated_by_command_fk
      FOREIGN KEY (workspace_id, updated_by_command_id) REFERENCES commands(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

-- The shape arrange-my-dashboard checks (placedCards in @routiq/contracts),
-- kept loose here: null for the standard dashboard, else an array.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'dashboard_layouts_shape_ck'
      AND conrelid = 'dashboard_layouts'::regclass
  ) THEN
    ALTER TABLE dashboard_layouts
      ADD CONSTRAINT dashboard_layouts_shape_ck
      CHECK (cards IS NULL OR jsonb_typeof(cards) = 'array');
  END IF;
END $$;

--> statement-breakpoint

ALTER TABLE dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_layouts FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'dashboard_layouts'
      AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON dashboard_layouts
      USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
      WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
  END IF;
END $$;

--> statement-breakpoint

-- Runtime grants (§4.4 layer 1): read, save a first one, save over it. Never deleted.
GRANT SELECT, INSERT, UPDATE ON dashboard_layouts TO routiq_app;

--> statement-breakpoint

-- Approval defaults for the command, for workspaces that predate it (a new
-- workspace gets the same rows from provisioning/packs/core.ts). Without them
-- it would meet APPROVAL_REQUIRED. Idempotent: NOT EXISTS per workspace and role.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, 'arrange-my-dashboard', NULL, NULL, NULL, NULL, r.role
FROM workspaces w
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN'), ('FINANCE')) AS r(role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = 'arrange-my-dashboard'
    AND ar.required_role = r.role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
    AND ar.amount_min_minor IS NULL
    AND ar.amount_max_minor IS NULL
);
