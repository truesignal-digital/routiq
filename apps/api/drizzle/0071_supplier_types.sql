-- Supplier types become the company's own (#888). parties.supplier_kind held
-- one of four fixed codes; it now holds the code of a SUPPLIER_TYPE category,
-- which the company adds to from the supplier form. The four codes become four
-- categories in every workspace, so each supplier keeps the type it has and no
-- party row is rewritten. A new workspace gets them from
-- provisioning/packs/core.ts; supplier-types.migration.test.ts holds the two
-- copies together.
--
-- The contact columns are optional and empty for every existing supplier.
-- Idempotent throughout: a second pass changes nothing (migration-replay.test.ts).

ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "contact_name" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "email" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "address" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "town" text;--> statement-breakpoint
ALTER TABLE "parties" ADD COLUMN IF NOT EXISTS "location_note" text;--> statement-breakpoint

INSERT INTO categories (workspace_id, kind, code, label_fr, label_en, active)
SELECT w.id, 'SUPPLIER_TYPE', c.code, c.label_fr, c.label_en, true
FROM workspaces w
CROSS JOIN (
  VALUES
    ('GARAGE', 'Garage', 'Garage'),
    ('FUEL_STATION', 'Station-service', 'Fuel station'),
    ('PARTS_SELLER', 'Vendeur de pièces', 'Parts seller'),
    ('OTHER', 'Autre', 'Other')
) AS c(code, label_fr, label_en)
ON CONFLICT (workspace_id, kind, code) DO NOTHING;

--> statement-breakpoint

-- The same constraint name, so 0053's guard still finds it if that file is
-- replayed. The list of types is data now; the check holds the code's shape,
-- the one create-category accepts.
ALTER TABLE parties DROP CONSTRAINT IF EXISTS parties_supplier_kind_ck;

--> statement-breakpoint

ALTER TABLE parties
  ADD CONSTRAINT parties_supplier_kind_ck
  CHECK (supplier_kind IS NULL OR (supplier_kind ~ '^[A-Z][A-Z0-9_]*$' AND length(supplier_kind) <= 40));
