-- Work the server does outside a request (docs/adr/0022): one row per job, ids
-- only. Imports and notifications both use it.
--
-- Table conventions as in 0063: composite tenant FK, RLS with FORCE, explicit
-- grants. The runtime may not delete a job: a finished one stays as the proof
-- that it ran.

CREATE TABLE "background_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"once_key" text,
	"exclusive_key" text,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"last_error_code" text,
	"finished_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_by_command_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"row_version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "background_jobs" ADD CONSTRAINT "background_jobs_created_by_command_id_commands_id_fk" FOREIGN KEY ("created_by_command_id") REFERENCES "public"."commands"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "background_jobs_ws_id_uq" ON "background_jobs" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "background_jobs_once_uq" ON "background_jobs" USING btree ("workspace_id","kind","once_key");--> statement-breakpoint
CREATE UNIQUE INDEX "background_jobs_exclusive_uq" ON "background_jobs" USING btree ("workspace_id","exclusive_key") WHERE finished_at is null and failed_at is null;--> statement-breakpoint
CREATE INDEX "background_jobs_due_idx" ON "background_jobs" USING btree ("kind","run_after") WHERE finished_at is null and failed_at is null;
--> statement-breakpoint
ALTER TABLE background_jobs
  ADD CONSTRAINT background_jobs_ws_command_fk
  FOREIGN KEY (workspace_id, created_by_command_id) REFERENCES commands(workspace_id, id);
--> statement-breakpoint
-- It ends once, and a job that ended is held by nobody.
ALTER TABLE background_jobs
  ADD CONSTRAINT background_jobs_state_ck
  CHECK (
    attempts >= 0
    AND (lease_token IS NULL) = (lease_until IS NULL)
    AND (finished_at IS NULL OR failed_at IS NULL)
    AND (failed_at IS NULL OR last_error_code IS NOT NULL)
    AND (lease_token IS NULL OR (finished_at IS NULL AND failed_at IS NULL))
  );
--> statement-breakpoint
ALTER TABLE background_jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE background_jobs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON background_jobs
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON background_jobs TO routiq_app;
