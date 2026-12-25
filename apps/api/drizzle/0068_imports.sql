-- A company brings its own file (docs/adr/0021): the file and its answers, its
-- sheets, its rows, and the row a command came from.
--
-- Table conventions as in 0063: composite tenant FK, RLS with FORCE, explicit
-- grants, approval defaults for the companies that already exist. The runtime
-- may delete none of these rows: an import nobody wants is DISCARDED.

CREATE TABLE "import_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"sheet_position" integer NOT NULL,
	"line" integer NOT NULL,
	"hidden" boolean NOT NULL,
	"cells" jsonb NOT NULL,
	"corrections" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"decision" text,
	"record_id" uuid,
	"plan" jsonb,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "import_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"hidden" boolean NOT NULL,
	"included" boolean NOT NULL,
	"header_line" integer,
	"columns" jsonb NOT NULL,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "imports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"artifact_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"status" text DEFAULT 'DRAFT' NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prepared_by_principal_id" uuid NOT NULL,
	"confirmed_by_principal_id" uuid,
	"confirmed_at" timestamp with time zone,
	"confirmed_counts" jsonb,
	"created_by_command_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commands" ADD COLUMN "import_row_id" uuid;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_rows" ADD CONSTRAINT "import_rows_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_sheets" ADD CONSTRAINT "import_sheets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_sheets" ADD CONSTRAINT "import_sheets_import_id_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_sheets" ADD CONSTRAINT "import_sheets_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_artifact_id_source_artifacts_id_fk" FOREIGN KEY ("artifact_id") REFERENCES "public"."source_artifacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_prepared_by_principal_id_principals_id_fk" FOREIGN KEY ("prepared_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_confirmed_by_principal_id_principals_id_fk" FOREIGN KEY ("confirmed_by_principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "imports" ADD CONSTRAINT "imports_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "import_rows_ws_id_uq" ON "import_rows" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_rows_line_uq" ON "import_rows" USING btree ("import_id","sheet_position","line");--> statement-breakpoint
CREATE UNIQUE INDEX "import_sheets_ws_id_uq" ON "import_sheets" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "import_sheets_position_uq" ON "import_sheets" USING btree ("import_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "imports_ws_id_uq" ON "imports" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "imports_ws_kind_file_uq" ON "imports" USING btree ("workspace_id","kind","sha256") WHERE "imports"."status" <> 'DISCARDED';--> statement-breakpoint
CREATE INDEX "imports_ws_created_idx" ON "imports" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "commands_ws_import_row_idx" ON "commands" USING btree ("workspace_id","import_row_id") WHERE "commands"."import_row_id" is not null;
--> statement-breakpoint
ALTER TABLE imports
  ADD CONSTRAINT imports_ws_artifact_fk
  FOREIGN KEY (workspace_id, artifact_id) REFERENCES source_artifacts(workspace_id, id),
  ADD CONSTRAINT imports_ws_prepared_by_fk
  FOREIGN KEY (workspace_id, prepared_by_principal_id) REFERENCES memberships(workspace_id, principal_id),
  ADD CONSTRAINT imports_ws_confirmed_by_fk
  FOREIGN KEY (workspace_id, confirmed_by_principal_id) REFERENCES memberships(workspace_id, principal_id),
  ADD CONSTRAINT imports_ws_command_fk
  FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id),
  ADD CONSTRAINT imports_state_ck
  CHECK (
    status IN ('DRAFT', 'CONFIRMED', 'DISCARDED')
    AND (status = 'CONFIRMED') = (confirmed_at IS NOT NULL)
    AND (confirmed_at IS NULL) = (confirmed_by_principal_id IS NULL)
    AND (confirmed_at IS NULL) = (confirmed_counts IS NULL)
    AND row_version > 0
  );
--> statement-breakpoint
ALTER TABLE import_sheets
  ADD CONSTRAINT import_sheets_ws_import_fk
  FOREIGN KEY (workspace_id, import_id) REFERENCES imports(workspace_id, id),
  ADD CONSTRAINT import_sheets_ws_command_fk
  FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id),
  ADD CONSTRAINT import_sheets_line_ck
  CHECK (position >= 0 AND (header_line IS NULL OR header_line > 0) AND row_version > 0);
--> statement-breakpoint
-- The database itself refuses a plan without the id its record will have.
ALTER TABLE import_rows
  ADD CONSTRAINT import_rows_ws_import_fk
  FOREIGN KEY (workspace_id, import_id) REFERENCES imports(workspace_id, id),
  ADD CONSTRAINT import_rows_ws_command_fk
  FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id),
  ADD CONSTRAINT import_rows_state_ck
  CHECK (
    line > 0
    AND (decision IS NULL OR decision IN ('IMPORT', 'SKIP'))
    AND (plan IS NULL OR record_id IS NOT NULL)
    AND row_version > 0
  );
--> statement-breakpoint
ALTER TABLE commands
  ADD CONSTRAINT commands_ws_import_row_fk
  FOREIGN KEY (workspace_id, import_row_id) REFERENCES import_rows(workspace_id, id),
  ADD CONSTRAINT commands_import_row_origin_ck
  CHECK (import_row_id IS NULL OR origin = 'CSV_IMPORT');
--> statement-breakpoint
ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON imports
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
ALTER TABLE import_sheets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE import_sheets FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_sheets
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_rows
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON imports, import_sheets, import_rows TO routiq_app;
--> statement-breakpoint
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, c.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (
  VALUES
    ('start-import'),
    ('set-import-columns'),
    ('answer-import-questions'),
    ('correct-import-rows'),
    ('confirm-import'),
    ('discard-import')
) AS c(command_type)
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN')) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = c.command_type
    AND ar.required_role = r.required_role
    AND ar.category_code IS NULL
    AND ar.branch_id IS NULL
);
