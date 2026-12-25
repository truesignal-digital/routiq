-- The company's own name, logo and colour (#889, #350). company_settings names the
-- current logo; the file is a source_artifacts row finalized as a logo, which
-- is what `purpose` records, with the size and ground measured at that moment.
-- Null everywhere for what exists today: no company has a logo, every stored
-- file is evidence, and the app keeps showing ROUTIQ's logo.
--
-- Idempotent throughout: a second pass changes nothing (migration-replay.test.ts).

ALTER TABLE "company_settings" ADD COLUMN IF NOT EXISTS "logo_artifact_id" uuid;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN IF NOT EXISTS "colour_hue" integer;--> statement-breakpoint
ALTER TABLE "company_settings" ADD COLUMN IF NOT EXISTS "colour_shade" text;--> statement-breakpoint
ALTER TABLE "source_artifacts" ADD COLUMN IF NOT EXISTS "purpose" text;--> statement-breakpoint
ALTER TABLE "source_artifacts" ADD COLUMN IF NOT EXISTS "image_width" integer;--> statement-breakpoint
ALTER TABLE "source_artifacts" ADD COLUMN IF NOT EXISTS "image_height" integer;--> statement-breakpoint
ALTER TABLE "source_artifacts" ADD COLUMN IF NOT EXISTS "logo_ground" text;--> statement-breakpoint

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'company_settings_logo_artifact_id_source_artifacts_id_fk'
      AND conrelid = 'company_settings'::regclass
  ) THEN
    ALTER TABLE "company_settings" ADD CONSTRAINT "company_settings_logo_artifact_id_source_artifacts_id_fk" FOREIGN KEY ("logo_artifact_id") REFERENCES "public"."source_artifacts"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;

--> statement-breakpoint

-- Composite tenant FK (§4.4 layer 3): a company's logo is a file of its own.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'company_settings_ws_logo_artifact_fk'
      AND conrelid = 'company_settings'::regclass
  ) THEN
    ALTER TABLE company_settings
      ADD CONSTRAINT company_settings_ws_logo_artifact_fk
      FOREIGN KEY (workspace_id, logo_artifact_id) REFERENCES source_artifacts(workspace_id, id);
  END IF;
END $$;

--> statement-breakpoint

-- A logo always carries its measures, and evidence never does.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'source_artifacts_logo_ck'
      AND conrelid = 'source_artifacts'::regclass
  ) THEN
    ALTER TABLE source_artifacts
      ADD CONSTRAINT source_artifacts_logo_ck
      CHECK (
        (purpose IS NULL AND image_width IS NULL AND image_height IS NULL AND logo_ground IS NULL)
        OR (
          purpose IS NOT NULL AND purpose = 'COMPANY_LOGO'
          AND image_width IS NOT NULL AND image_width > 0
          AND image_height IS NOT NULL AND image_height > 0
          AND logo_ground IS NOT NULL AND logo_ground IN ('ANY', 'LIGHT', 'DARK')
        )
      );
  END IF;
END $$;

--> statement-breakpoint

-- A colour is a hue and a shade, or ROUTIQ's when both are null.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conname = 'company_settings_colour_ck'
      AND conrelid = 'company_settings'::regclass
  ) THEN
    ALTER TABLE company_settings
      ADD CONSTRAINT company_settings_colour_ck
      CHECK (
        (colour_hue IS NULL AND colour_shade IS NULL)
        OR (
          colour_hue IS NOT NULL AND colour_hue BETWEEN 0 AND 359
          AND colour_shade IS NOT NULL AND colour_shade IN ('DEEP', 'STRONG', 'SOFT')
        )
      );
  END IF;
END $$;

--> statement-breakpoint

-- 0030 took UPDATE on workspaces away because nothing used it and the table has
-- no row_version. The company's name is now changed by update-company-details,
-- under company_settings.row_version; only that column is given back.
GRANT UPDATE (name) ON workspaces TO routiq_app;

--> statement-breakpoint

-- Approval defaults for the four commands, for workspaces that predate them
-- (a new workspace gets the same rows from provisioning/packs/core.ts).
-- Company settings belong to Direction and the Administrators (ADR-0013); no
-- matching rule means APPROVAL_REQUIRED.
INSERT INTO approval_rules (
  workspace_id, command_type, category_code, branch_id,
  amount_min_minor, amount_max_minor, required_role
)
SELECT w.id, c.command_type, NULL, NULL, NULL, NULL, r.required_role
FROM workspaces w
CROSS JOIN (VALUES ('update-company-details'), ('set-company-logo'), ('remove-company-logo'), ('set-company-colour')) AS c(command_type)
CROSS JOIN (VALUES ('DIRECTOR'), ('ADMIN')) AS r(required_role)
WHERE NOT EXISTS (
  SELECT 1 FROM approval_rules ar
  WHERE ar.workspace_id = w.id
    AND ar.command_type = c.command_type
    AND ar.required_role = r.required_role
);
