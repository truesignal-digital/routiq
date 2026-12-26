CREATE TABLE "sign_in_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"key_hash" text NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sign_in_failures" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"failures" integer NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "sign_in_device_id" uuid;--> statement-breakpoint
ALTER TABLE "sign_in_devices" ADD CONSTRAINT "sign_in_devices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sign_in_devices" ADD CONSTRAINT "sign_in_devices_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sign_in_failures" ADD CONSTRAINT "sign_in_failures_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sign_in_devices_ws_principal_key_uq" ON "sign_in_devices" USING btree ("workspace_id","principal_id","key_hash");--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_sign_in_device_id_sign_in_devices_id_fk" FOREIGN KEY ("sign_in_device_id") REFERENCES "public"."sign_in_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Hand-written from here on (#962). A device belongs to a member of the same
-- company, and a session to a device of the same member.
ALTER TABLE sign_in_devices
  ADD CONSTRAINT sign_in_devices_ws_principal_fk
  FOREIGN KEY (workspace_id, principal_id)
  REFERENCES memberships(workspace_id, principal_id);
--> statement-breakpoint
ALTER TABLE sign_in_devices
  ADD CONSTRAINT sign_in_devices_ws_principal_id_uq UNIQUE (workspace_id, principal_id, id);
--> statement-breakpoint
ALTER TABLE sessions
  ADD CONSTRAINT sessions_ws_principal_device_fk
  FOREIGN KEY (workspace_id, principal_id, sign_in_device_id)
  REFERENCES sign_in_devices(workspace_id, principal_id, id);
--> statement-breakpoint
ALTER TABLE sign_in_devices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sign_in_devices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON sign_in_devices
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
ALTER TABLE sign_in_failures ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE sign_in_failures FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON sign_in_failures
  USING (workspace_id = current_setting('app.workspace_id', true)::uuid)
  WITH CHECK (workspace_id = current_setting('app.workspace_id', true)::uuid);
--> statement-breakpoint
-- Commands count a wrong current PIN and lift locks; only sign-in adds a device.
-- Nothing outside sign-in reads or writes sign_in_failures, so it gets no grant.
GRANT SELECT, UPDATE (failed_attempts, locked_until) ON sign_in_devices TO routiq_app;
