-- The Console's sign-in and its database role (ADR-0020, #364).
--
-- platform: our own staff's accounts, sessions, sign-in steps and sign-in log.
-- A schema of its own because it belongs to no company. routiq_app gets nothing
-- on it.
--
-- routiq_console: what the Console's server connects as. It may read a
-- company's setup and nothing else, whatever the code asks. It is created
-- without a password, so nobody can sign in as it until a deploy sets one; an
-- install without a Console never does. db/console-grants.test.ts holds the
-- full list of what it can reach.
--
-- Adds only: no existing row or rule changes.

CREATE SCHEMA "platform";
--> statement-breakpoint
CREATE TABLE "platform"."operator_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "operator_challenges_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "platform"."operator_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform"."operator_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"operator_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "operator_sessions_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "platform"."operators" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_id" uuid NOT NULL,
	"username" text NOT NULL,
	"display_name" text NOT NULL,
	"password_hash" text,
	"totp_secret" text,
	"totp_last_step" bigint,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"wrong_codes_at" timestamp with time zone[] DEFAULT '{}'::timestamptz[] NOT NULL,
	"closed_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"setup_token_hash" text,
	"setup_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operators_principal_id_unique" UNIQUE("principal_id"),
	CONSTRAINT "operators_setup_token_hash_unique" UNIQUE("setup_token_hash"),
	CONSTRAINT "operators_activated_check" CHECK ("platform"."operators"."activated_at" is null or ("platform"."operators"."password_hash" is not null and "platform"."operators"."totp_secret" is not null))
);
--> statement-breakpoint
ALTER TABLE "platform"."operator_challenges" ADD CONSTRAINT "operator_challenges_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "platform"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."operator_events" ADD CONSTRAINT "operator_events_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "platform"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."operator_sessions" ADD CONSTRAINT "operator_sessions_operator_id_operators_id_fk" FOREIGN KEY ("operator_id") REFERENCES "platform"."operators"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform"."operators" ADD CONSTRAINT "operators_principal_id_principals_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."principals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operator_events_operator_idx" ON "platform"."operator_events" USING btree ("operator_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "operators_username_uq" ON "platform"."operators" USING btree ("username") WHERE "platform"."operators"."disabled_at" is null;
--> statement-breakpoint
ALTER TABLE "platform"."operator_events" ADD CONSTRAINT "operator_events_kind_check" CHECK ("kind" IN (
  'ACCOUNT_CREATED', 'ACCOUNT_RESET', 'ACCOUNT_DISABLED', 'SETUP_COMPLETED', 'PASSWORD_REFUSED',
  'CODE_REFUSED', 'ACCOUNT_LOCKED', 'ACCOUNT_CLOSED', 'SIGNED_IN', 'SIGNED_OUT'
));
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'routiq_console') THEN
    CREATE ROLE routiq_console LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END $$;
--> statement-breakpoint

-- Our staff's accounts. The Console signs people in; creating, naming and
-- disabling an account stay on the server's command line, which uses the owner.
GRANT USAGE ON SCHEMA "platform" TO routiq_console;--> statement-breakpoint
GRANT SELECT ON "platform"."operators" TO routiq_console;--> statement-breakpoint
GRANT UPDATE (
  "password_hash", "totp_secret", "totp_last_step", "failed_attempts", "locked_until", "wrong_codes_at",
  "closed_at", "activated_at", "setup_token_hash", "setup_expires_at"
) ON "platform"."operators" TO routiq_console;--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "platform"."operator_challenges" TO routiq_console;--> statement-breakpoint
GRANT SELECT, INSERT ON "platform"."operator_sessions" TO routiq_console;--> statement-breakpoint
GRANT UPDATE ("ended_at") ON "platform"."operator_sessions" TO routiq_console;--> statement-breakpoint
GRANT INSERT ON "platform"."operator_events" TO routiq_console;--> statement-breakpoint

-- A company's setup. A new column is not readable until it is named here.
GRANT USAGE ON SCHEMA "public" TO routiq_console;--> statement-breakpoint
GRANT SELECT ("id", "slug", "name", "created_at") ON "workspaces" TO routiq_console;--> statement-breakpoint
GRANT SELECT ("id", "workspace_id", "code", "name", "active") ON "branches" TO routiq_console;--> statement-breakpoint
GRANT SELECT ("workspace_id", "preset_code", "enabled") ON "workspace_templates" TO routiq_console;--> statement-breakpoint
GRANT SELECT (
  "id", "workspace_id", "module_code", "enabled", "updated_by_command_id", "updated_at", "row_version"
), INSERT, UPDATE ("enabled", "updated_by_command_id", "updated_at", "row_version")
  ON "workspace_modules" TO routiq_console;--> statement-breakpoint

-- What a module change writes beside the switch itself: its receipt, completed
-- once, and its history row, never edited.
GRANT SELECT (
  "id", "workspace_id", "command_type", "command_version", "scope", "status", "initiated_by_principal_id",
  "idempotency_key", "payload", "payload_hash", "result", "executed_at"
), INSERT, UPDATE ("result", "duration_ms") ON "commands" TO routiq_console;--> statement-breakpoint
GRANT SELECT (
  "id", "workspace_id", "command_id", "event_type", "actor_principal_id", "scope", "entity_type", "entity_id",
  "before_state", "after_state", "changed_fields", "occurred_at"
), INSERT ON "audit_events" TO routiq_console;--> statement-breakpoint

-- Row rules. These six let this role see every company, which
-- tenant_isolation would not.
CREATE POLICY console_every_company ON "workspaces" FOR SELECT TO routiq_console USING (true);--> statement-breakpoint
CREATE POLICY console_every_company ON "branches" FOR SELECT TO routiq_console USING (true);--> statement-breakpoint
CREATE POLICY console_every_company ON "workspace_templates" FOR SELECT TO routiq_console USING (true);--> statement-breakpoint
CREATE POLICY console_every_company ON "workspace_modules" TO routiq_console USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY console_every_company ON "commands" TO routiq_console USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY console_every_company ON "audit_events" TO routiq_console USING (true) WITH CHECK (true);--> statement-breakpoint

-- A receipt is completed once: the command writes its result in the same
-- transaction, and nothing here may rewrite it after that.
CREATE POLICY console_receipt_completed_once ON "commands" AS RESTRICTIVE FOR UPDATE TO routiq_console
  USING (result IS NULL) WITH CHECK (true);--> statement-breakpoint

-- Receipts and history also hold the company's own work, and what provisioning
-- recorded about its people. These two are RESTRICTIVE: they cap every other
-- rule, tenant_isolation included, which applies to all roles and would open a
-- company's own rows to a query that set app.workspace_id.
CREATE POLICY console_module_receipts_only ON "commands" AS RESTRICTIVE TO routiq_console
  USING (scope = 'PLATFORM' AND command_type IN ('enable-module', 'disable-module'))
  WITH CHECK (scope = 'PLATFORM' AND command_type IN ('enable-module', 'disable-module'));--> statement-breakpoint
CREATE POLICY console_setup_history_only ON "audit_events" AS RESTRICTIVE TO routiq_console
  USING (
    scope = 'PLATFORM' AND (
      (entity_type = 'workspace_module' AND event_type IN ('module.enabled', 'module.disabled'))
      OR (entity_type = 'workspace_template' AND event_type IN (
        'template_preset.enabled', 'template_preset.disabled', 'template_preset.materialized'
      ))
    )
  )
  WITH CHECK (
    scope = 'PLATFORM' AND entity_type = 'workspace_module' AND event_type IN ('module.enabled', 'module.disabled')
  );
