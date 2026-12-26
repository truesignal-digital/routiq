import {
  CANCELLATION_REASON_CODES,
  CATEGORY_KINDS,
  COMPANY_LOGO_GROUNDS,
  COMPANY_LOGO_PURPOSE,
  COMPANY_THEMES,
  EVIDENCE_POLICIES,
  INVENTORY_UNITS,
  MODULE_CODES,
  NOTE_ENTITY_TYPES,
  PAYMENT_DIRECTIONS,
  PAYMENT_METHODS,
  PRINCIPAL_TYPES,
  PROFITABILITY_LAYERS,
  PURCHASE_DECISION_KINDS,
  PURCHASE_REFUSAL_REASONS,
  PURCHASE_REVISION_STATES,
  ROLES,
  SETTLEMENT_PAID_BY,
  STORED_STOCK_COUNT_REASONS,
  STOCK_COUNT_STATUSES,
  STOCK_MOVEMENT_KINDS,
  SUMMARY_SCHEDULES,
  TEMPLATE_CODES,
  TRANSFER_SETTLEMENT_OUTCOMES,
  TRIP_CANCELLATION_REASONS,
  type ActivityCompletenessCode,
  type CommandWarningCode,
  type DashboardRowData,
  type PlacedCard,
  type TripDiscrepancyCode,
} from "@routiq/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  doublePrecision,
  numeric,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Cell } from "../imports/file/cell.js";
import type { PlannedCommand } from "../imports/kind.js";
import type { SheetColumn } from "../imports/layout.js";

export interface StoredCommandOutcomeChild {
  entityType: "financial_entry";
  id: string;
  status: string;
  warnings: CommandWarningCode[];
}

export interface StoredCommandOutcome {
  commandId: string;
  recordId: string;
  rowVersion: number;
  recordStatus?: string;
  warnings: CommandWarningCode[];
  /** Composite commands only — must survive the receipt round trip for replay. */
  children?: StoredCommandOutcomeChild[];
  idempotentReplay: boolean;
}

/**
 * M0 seed schema: tenancy + command spine only.
 * Every tenant table carries workspace_id; composite tenant FKs and RLS
 * are added in SQL migrations (M1) — drizzle-kit generates the base DDL.
 */

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  defaultCurrency: text("default_currency").notNull().default("XAF"),
  timezone: text("timezone").notNull().default("Africa/Douala"),
  defaultLocale: text("default_locale").notNull().default("fr-CM"),
  status: text("status", { enum: ["ACTIVE", "SUSPENDED", "CLOSED"] })
    .notNull()
    .default("ACTIVE"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const branches = pgTable(
  "branches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("Africa/Douala"),
    active: boolean("active").notNull().default(true),
    createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
  },
  /**
   * Code and name both identify a branch within its workspace. The name is not
   * merely a label: the ambient-branch shell names the current lens by it (the
   * switcher, the scope line, the switch toast), so two branches called "Centre"
   * would leave a user unable to tell which agency they are scoped to.
   */
  (t) => [
    uniqueIndex("branches_ws_code_uq").on(t.workspaceId, t.code),
    uniqueIndex("branches_ws_name_uq").on(t.workspaceId, t.name),
  ],
);

export const principals = pgTable("principals", {
  id: uuid("id").primaryKey().defaultRandom(),
  principalType: text("principal_type", { enum: PRINCIPAL_TYPES }).notNull(),
  displayName: text("display_name").notNull(),
  externalSubject: text("external_subject"),
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id),
    role: text("role", { enum: ROLES }).notNull(),
    allBranches: boolean("all_branches").notNull().default(false),
    branchIds: uuid("branch_ids")
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    /**
     * The authorization boundary: `resolveAuthContext` refuses a deactivated
     * membership, so a revoked member cannot act even holding a live session.
     * Separate from `credentials.disabled_at` (the login boundary) because the
     * two are different doors — a principal may hold a membership without ever
     * holding a credential, and revoking access has to shut both.
     *
     * Deactivation is not deletion (§10): every historical row keeps pointing
     * at the principal.
     */
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("memberships_ws_principal_uq").on(t.workspaceId, t.principalId)],
);

/** App-owned username/PIN credentials for field roles — no email flow (§6a guard 1). */
export const credentials = pgTable(
  "credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    principalId: uuid("principal_id")
      .notNull()
      .references(() => principals.id),
    username: text("username").notNull(),
    pinHash: text("pin_hash").notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /**
     * The PIN was set by someone other than the member (provisioning, add-member,
     * reset-member-pin), so they must choose their own before doing anything
     * else. `change-my-pin` clears it; `requireAuth` holds every other route.
     */
    pinChangeRequired: boolean("pin_change_required").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("credentials_ws_username_uq").on(t.workspaceId, t.username)],
);

export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  principalId: uuid("principal_id")
    .notNull()
    .references(() => principals.id),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const commands = pgTable(
  "commands",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    commandType: text("command_type").notNull(),
    commandVersion: text("command_version").notNull().default("1"),
    /**
     * PLATFORM receipts are filed under the workspace their command created and
     * are initiated by a membership-less vendor operator. The column exists so
     * both consequences stay checkable in SQL: the tenant-actor FK is skipped
     * for them (see `tenant_actor_principal_id`) and their idempotency key is
     * unique per operator instead of per workspace.
     */
    scope: text("scope", { enum: ["WORKSPACE", "PLATFORM"] })
      .notNull()
      .default("WORKSPACE"),
    origin: text("origin", {
      enum: ["HUMAN_UI", "CSV_IMPORT", "OFFLINE_SYNC", "API", "AI_AGENT"],
    }).notNull(),
    status: text("status", {
      enum: ["EXECUTED", "REJECTED", "FAILED"],
    }).notNull(),
    initiatedByPrincipalId: uuid("initiated_by_principal_id")
      .notNull()
      .references(() => principals.id),
    /**
     * REJECTED/FAILED receipts get a server-generated id (the client commandId
     * must stay reusable for the retry); the envelope's commandId lands here.
     */
    clientCommandId: uuid("client_command_id"),
    /**
     * NULL exactly for platform receipts. The composite tenant-actor FK hangs
     * off this column instead of `initiated_by_principal_id`: MATCH SIMPLE
     * skips a row with a NULL member, so "the actor is a member of the
     * workspace" stays enforced for every workspace command while a
     * membership-less vendor operator can still own a receipt.
     */
    tenantActorPrincipalId: uuid("tenant_actor_principal_id").generatedAlwaysAs(
      sql`case when scope = 'PLATFORM' then null else initiated_by_principal_id end`,
    ),
    idempotencyKey: text("idempotency_key").notNull(),
    clientOccurredAt: timestamp("client_occurred_at", { withTimezone: true }),
    payload: jsonb("payload").notNull(),
    /**
     * Digest of the payload as it arrived, before redaction. It is what decides
     * whether a reused idempotency key carries the same call again: `payload`
     * has every secret replaced by one marker, so comparing it would read two
     * PIN resets under one key as the same request. NULL on rows written before
     * this column existed, which fall back to comparing payloads.
     */
    payloadHash: text("payload_hash"),
    result: jsonb("result").$type<StoredCommandOutcome>(),
    failureCode: text("failure_code"),
    approvalOutcome: text("approval_outcome", {
      enum: ["AUTO_APPROVED", "APPROVAL_REQUIRED"],
    }),
    approvalRuleId: uuid("approval_rule_id"),
    executedAt: timestamp("executed_at", { withTimezone: true }).notNull().defaultNow(),
    /** Server time from receiving the call to finalising its receipt, before commit. Null on receipts written before 0040. */
    durationMs: integer("duration_ms"),
    /** The import row this command came from (ADR-0021). Set by the import job alone, never by a request. */
    importRowId: uuid("import_row_id"),
  },
  // Partial: only success consumes the idempotency key. REJECTED/FAILED rows
  // are a retry/debugging trail and may repeat per key.
  (t) => [
    uniqueIndex("commands_ws_idem_uq")
      .on(t.workspaceId, t.idempotencyKey)
      .where(sql`${t.status} = 'EXECUTED'`),
    // A platform command's workspace is its own output, so a replayed one would
    // land in a fresh workspace and never collide above. The operator is what
    // stays constant across the retry, so the key is unique per operator.
    uniqueIndex("commands_platform_idem_uq")
      .on(t.initiatedByPrincipalId, t.idempotencyKey)
      .where(sql`${t.status} = 'EXECUTED' and ${t.scope} = 'PLATFORM'`),
    index("commands_ws_import_row_idx")
      .on(t.workspaceId, t.importRowId)
      .where(sql`${t.importRowId} is not null`),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    commandId: uuid("command_id")
      .notNull()
      .references(() => commands.id),
    eventType: text("event_type").notNull(),
    actorPrincipalId: uuid("actor_principal_id")
      .notNull()
      .references(() => principals.id),
    /** Mirrors `commands.scope`: a platform command's audit trail has a non-member actor. */
    scope: text("scope", { enum: ["WORKSPACE", "PLATFORM"] })
      .notNull()
      .default("WORKSPACE"),
    tenantActorPrincipalId: uuid("tenant_actor_principal_id").generatedAlwaysAs(
      sql`case when scope = 'PLATFORM' then null else actor_principal_id end`,
    ),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    beforeState: jsonb("before_state"),
    afterState: jsonb("after_state"),
    changedFields: text("changed_fields").array(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Covers the per-record history read whole: the three equality columns, then
  // the keyset pair in the order the walk reads them. `nullsFirst` is not
  // cosmetic — it is Postgres's own default for DESC, and the plain `desc`
  // `keysetOrderBy` emits only stays sort-free against an index declared the
  // same way. (`occurred_at` is NOT NULL, so no row ever lands in that tail.)
  (t) => [
    index("audit_events_ws_entity_occurred_idx").on(
      t.workspaceId,
      t.entityType,
      t.entityId,
      t.occurredAt.desc().nullsFirst(),
      t.id,
    ),
    // The dispatcher's "every command writes its own audit event" check (#153)
    // looks events up by command on every write; without this it scans the table.
    index("audit_events_ws_command_idx").on(t.workspaceId, t.commandId),
  ],
);

export const workspaceModules = pgTable(
  "workspace_modules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    moduleCode: text("module_code", { enum: MODULE_CODES }).notNull(),
    enabled: boolean("enabled").notNull(),
    updatedByCommandId: uuid("updated_by_command_id")
      .notNull()
      .references(() => commands.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [uniqueIndex("workspace_modules_ws_module_uq").on(t.workspaceId, t.moduleCode)],
);

export const workspaceTemplates = pgTable(
  "workspace_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    presetCode: text("preset_code", { enum: TEMPLATE_CODES }).notNull(),
    enabled: boolean("enabled").notNull(),
    updatedByCommandId: uuid("updated_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [uniqueIndex("workspace_templates_ws_preset_uq").on(t.workspaceId, t.presetCode)],
);

/** Tenant-editable approval rules (§5.2). Null filter columns are wildcards. */
export const approvalRules = pgTable("approval_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  commandType: text("command_type").notNull(),
  categoryCode: text("category_code"),
  branchId: uuid("branch_id").references(() => branches.id),
  amountMinMinor: bigint("amount_min_minor", { mode: "bigint" }),
  amountMaxMinor: bigint("amount_max_minor", { mode: "bigint" }),
  requiredRole: text("required_role", { enum: ROLES }).notNull(),
  createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  rowVersion: integer("row_version").notNull().default(1),
});

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    assetCode: text("asset_code").notNull(),
    assetClassCode: text("asset_class_code").notNull(),
    templateCode: text("template_code", {
      enum: ["TRUCKING", "PASSENGER_TRANSPORT"],
    }).notNull(),
    lifecycleStatus: text("lifecycle_status", {
      enum: [
        "REGISTERED",
        "IN_SERVICE",
        "UNDER_MAINTENANCE",
        "SOLD",
        "RETIRED",
        "WRITTEN_OFF",
      ],
    })
      .notNull()
      .default("REGISTERED"),
    registrationNumber: text("registration_number"),
    chassisNumber: text("chassis_number"),
    manufacturer: text("manufacturer"),
    model: text("model"),
    modelYear: integer("model_year"),
    /** The code of a category of kind FUEL_TYPE (#766). */
    fuelTypeCode: text("fuel_type_code"),
    /** What the tanks hold together. */
    tankLitres: integer("tank_litres"),
    acquisitionDate: date("acquisition_date"),
    acquisitionAmountMinor: bigint("acquisition_amount_minor", { mode: "bigint" }),
    currency: text("currency").notNull().default("XAF"),
    customValues: jsonb("custom_values")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    templateVersion: integer("template_version").notNull().default(1),
    commissionedAt: timestamp("commissioned_at", { withTimezone: true }),
    custodianMembershipId: uuid("custodian_membership_id").references(() => memberships.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("assets_ws_code_uq").on(t.workspaceId, t.assetCode)],
);

export const categories = pgTable(
  "categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text("kind", {
      enum: CATEGORY_KINDS,
    }).notNull(),
    code: text("code").notNull(),
    labelFr: text("label_fr").notNull(),
    labelEn: text("label_en").notNull(),
    /**
     * §4.2: the profitability layer lives on the category only — no second
     * classification column to disagree with it. Required (CHECK in migration)
     * for REVENUE_CATEGORY/EXPENSE_CATEGORY kinds, null for the rest.
     */
    profitabilityLayer: text("profitability_layer", {
      enum: PROFITABILITY_LAYERS,
    }),
    /** §5.4: NO_RECEIPT_EXPECTED categories become declared cash expenses — warned, never blocked. */
    evidencePolicy: text("evidence_policy", {
      enum: EVIDENCE_POLICIES,
    })
      .notNull()
      .default("RECEIPT_EXPECTED"),
    /**
     * ISSUE_TYPE only (#28): picking this kind of fault pre-checks the
     * reporter's safety-critical box. A default, never a decision — the
     * interval opens on the reporter's confirmed flag, not on this column.
     */
    defaultSafetyCritical: boolean("default_safety_critical").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("categories_ws_kind_code_uq").on(t.workspaceId, t.kind, t.code)],
);

/**
 * Compliance documents (§3.1). Append-only: renewal inserts a new row whose
 * supersedes_document_id points at the original; originals are never edited and
 * supersession state is derived, not stored on the old row.
 */
export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    documentTypeCode: text("document_type_code").notNull(),
    title: text("title"),
    documentNumber: text("document_number"),
    issuedAt: date("issued_at"),
    expiresAt: date("expires_at"),
    supersedesDocumentId: uuid("supersedes_document_id"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("documents_supersedes_uq").on(t.workspaceId, t.supersedesDocumentId),
    // The vehicle workspace reads a vehicle's documents for its history and
    // its expiry attention; nothing indexed them by asset before.
    index("documents_ws_asset_idx").on(t.workspaceId, t.assetId),
  ],
);

/**
 * A supplier's cover on one vehicle (#767). Append-only like documents: a
 * correction, or an early end (`end_reason`), is a new row that supersedes the
 * one before it. Whether a warranty is in force is worked out when it is read.
 */
export const vehicleWarranties = pgTable(
  "vehicle_warranties",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    kmLimit: integer("km_limit"),
    supplierId: uuid("supplier_id")
      .notNull()
      .references((): AnyPgColumn => parties.id),
    /** The supplier's name as it stood when this was written. */
    supplierName: text("supplier_name").notNull(),
    note: text("note"),
    endReason: text("end_reason"),
    supersedesWarrantyId: uuid("supersedes_warranty_id").references((): AnyPgColumn => vehicleWarranties.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("vehicle_warranties_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("vehicle_warranties_supersedes_uq").on(t.workspaceId, t.supersedesWarrantyId),
    index("vehicle_warranties_ws_asset_idx").on(t.workspaceId, t.assetId),
  ],
);

/** Immutable, hashed evidence blobs (§3.4). No update path exists by design. */
export const sourceArtifacts = pgTable("source_artifacts", {
  id: uuid("id").primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  storageKey: text("storage_key").notNull().unique(),
  sha256: text("sha256").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: bigint("size_bytes", { mode: "bigint" }).notNull(),
  originalFileName: text("original_file_name"),
  uploadedByPrincipalId: uuid("uploaded_by_principal_id")
    .notNull()
    .references(() => principals.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * Set on a file finalized as something other than evidence (#889): only a
   * `COMPANY_LOGO` upload was checked, resized and measured as one, so only
   * such a file may become the company's logo. The measures come with it.
   */
  purpose: text("purpose", { enum: [COMPANY_LOGO_PURPOSE] }),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  logoGround: text("logo_ground", { enum: COMPANY_LOGO_GROUNDS }),
});

export const commandSourceArtifacts = pgTable(
  "command_source_artifacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    commandId: uuid("command_id")
      .notNull()
      .references(() => commands.id),
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => sourceArtifacts.id),
  },
  (t) => [uniqueIndex("command_artifacts_uq").on(t.commandId, t.artifactId)],
);

/**
 * Monthly posting periods (§4.3) — the strict boundary. Auto-created OPEN by
 * the first command that posts into the month; LockPeriod is the ceremony.
 * A locked month is only reopened via ReopenPeriod (finance role + reason).
 */
export const postingPeriods = pgTable(
  "posting_periods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Calendar month in the workspace timezone, 'YYYY-MM'. */
    periodCode: text("period_code").notNull(),
    status: text("status", { enum: ["OPEN", "LOCKED"] })
      .notNull()
      .default("OPEN"),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lockedByCommandId: uuid("locked_by_command_id").references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("posting_periods_ws_code_uq").on(t.workspaceId, t.periodCode)],
);

/**
 * Financial entries (§4.2) — the part that must be right. Status transitions
 * are the only edits after insert; posted amounts are corrected exclusively by
 * reversal (reverses_entry_id), never edited. DRAFT is a client-side concept:
 * the server never stores drafts.
 */
export const financialEntries = pgTable(
  "financial_entries",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Human-readable `{branchCode}-{year}-{seq5}`, assigned server-side from number_counters. */
    entryNumber: text("entry_number").notNull(),
    direction: text("direction", { enum: ["REVENUE", "EXPENSE"] }).notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id),
    /** When it economically happened — may differ from the posting period (late postings). */
    economicDate: date("economic_date").notNull(),
    /** Null until POSTED; period resolved at posting time, never at submission. */
    postingPeriodId: uuid("posting_period_id").references(() => postingPeriods.id),
    isLatePosting: boolean("is_late_posting").notNull().default(false),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    /**
     * The payee as text: typed, or the supplier's name when the entry picked one
     * (ADR-0016), written at that moment so a later rename does not rewrite it.
     */
    counterpartyName: text("counterparty_name"),
    /**
     * The supplier the entry was paid to, picked from the list (ADR-0016). Null
     * on revenue and on entries that typed the payee. Composite tenant FK
     * `(workspace_id, party_id)` in migration 0053; never changes after insert.
     */
    partyId: uuid("party_id").references((): AnyPgColumn => parties.id),
    description: text("description"),
    /** SIGNED minor units (XAF exponent 0). Reversal entries carry the negated amount. */
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 }).notNull().default("XAF"),
    /**
     * ON_ACCOUNT (ADR-0019): no money moved when the cost was recorded. What was
     * paid since is on the settlement's payments, so it needs `settlement_id`.
     */
    paymentMethod: text("payment_method", {
      enum: ["CASH", "MOMO", "OM", "BANK", "OTHER", "ON_ACCOUNT"],
    }).notNull(),
    /**
     * The answer to "who paid?" the cost was recorded with (ADR-0019). Null on
     * an entry that was never asked, which reads as neither paid nor owed. Set
     * once at insert; a reversal copies its original's (migration 0075).
     */
    settlementId: uuid("settlement_id").references((): AnyPgColumn => expenseSettlements.id),
    /** MoMo/OM transaction refs count as evidence (§5.4). */
    paymentReference: text("payment_reference"),
    sourceReference: text("source_reference"),
    estimateStatus: text("estimate_status", { enum: ["ACTUAL", "ESTIMATED"] })
      .notNull()
      .default("ACTUAL"),
    /** Litres of a fuel expense (#766). Null: not recorded, never worked out. */
    litres: numeric("litres", { precision: 6, scale: 1, mode: "number" }),
    status: text("status", {
      enum: ["SUBMITTED", "POSTED", "REJECTED", "REVERSED"],
    }).notNull(),
    rejectedReason: text("rejected_reason"),
    reversesEntryId: uuid("reverses_entry_id").references((): AnyPgColumn => financialEntries.id),
    /**
     * On a reversal row only, set once at insert: why the entry was cancelled
     * (#426). Text is the person's words, required for OTHER.
     */
    reversalReasonCode: text("reversal_reason_code", { enum: CANCELLATION_REASON_CODES }),
    reversalReasonText: text("reversal_reason_text"),
    /**
     * ORDINARY: a cost or an income, listed in Money, whether the money has
     * moved yet or not (ADR-0019). ALLOCATION (docs/specs/stock.md,
     * #758): a cost moved from the store to a vehicle; amount 0, two signed
     * postings in their own categories, POSTED at once, never listed with the
     * entries and never edited or cancelled in Money. Set once at insert.
     */
    entryKind: text("entry_kind", { enum: ["ORDINARY", "ALLOCATION"] })
      .notNull()
      .default("ORDINARY"),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("financial_entries_ws_number_uq").on(t.workspaceId, t.entryNumber),
    // An entry is reversed at most once — structural backstop for ENTRY_ALREADY_REVERSED.
    uniqueIndex("financial_entries_reverses_uq").on(t.workspaceId, t.reversesEntryId),
    index("financial_entries_ws_period_idx").on(t.workspaceId, t.postingPeriodId),
    index("financial_entries_ws_settlement_idx")
      .on(t.workspaceId, t.settlementId)
      .where(sql`${t.settlementId} is not null`),
  ],
);

/**
 * One answer to "who paid?", covering the cost entries that name it (ADR-0019,
 * docs/specs/payments.md). Append-only: a wrong answer is undone by cancelling
 * its entries. What is owed is calculated from the entries and the payments and
 * stored nowhere.
 */
export const expenseSettlements = pgTable(
  "expense_settlements",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** The entries' branch: the vehicle's, for a repair. */
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    /** One currency for the whole answer, so what is owed is one number. */
    currency: char("currency", { length: 3 }).notNull(),
    paidBy: text("paid_by", { enum: SETTLEMENT_PAID_BY }).notNull(),
    /**
     * Who paid with their own money (PERSON) or was given the cash (CASH_DESK).
     * Null when that is the member who answered and no Person is linked to their
     * login: the command's receipt names them.
     */
    personId: uuid("person_id").references((): AnyPgColumn => persons.id),
    /** NOT_PAID only: who is waiting for the money, from the list or typed. */
    partyId: uuid("party_id").references(() => parties.id),
    payeeName: text("payee_name"),
    /** CASH_DESK only: the amount handed over, whatever the repair cost. */
    cashGivenMinor: bigint("cash_given_minor", { mode: "bigint" }),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("expense_settlements_ws_id_uq").on(t.workspaceId, t.id),
    index("expense_settlements_ws_created_idx").on(t.workspaceId, t.createdAt, t.id),
  ],
);

/**
 * Money that changed hands for a settlement (ADR-0019). Never a cost: a payment
 * has no category and no posting, so no total of the books can include it.
 * Append-only; a cancellation is a second row that names the first and carries
 * its amount negated.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    settlementId: uuid("settlement_id")
      .notNull()
      .references(() => expenseSettlements.id),
    /** OUT: the company gives or pays. IN: the company takes cash back. */
    direction: text("direction", { enum: PAYMENT_DIRECTIONS }).notNull(),
    /** SIGNED minor units: negative on a cancellation only. */
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 }).notNull(),
    method: text("method", { enum: PAYMENT_METHODS }).notNull(),
    reference: text("reference"),
    paidOn: date("paid_on").notNull(),
    /** `paid_on`, or the day it was recorded when that month was already closed. */
    countsOn: date("counts_on").notNull(),
    note: text("note"),
    reversesPaymentId: uuid("reverses_payment_id").references((): AnyPgColumn => payments.id),
    reversalReasonCode: text("reversal_reason_code", { enum: CANCELLATION_REASON_CODES }),
    reversalReasonText: text("reversal_reason_text"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payments_ws_id_uq").on(t.workspaceId, t.id),
    // The structural backstop for PAYMENT_ALREADY_CANCELLED.
    uniqueIndex("payments_reverses_uq").on(t.workspaceId, t.reversesPaymentId),
    index("payments_ws_settlement_idx").on(t.workspaceId, t.settlementId),
    index("payments_ws_counts_on_idx").on(t.workspaceId, t.countsOn),
  ],
);

/**
 * A company or individual outside the fleet's own staff that the fleet pays or
 * that pays it (ADR-0016). Roles are columns: `supplier_kind` is non-null
 * exactly when the party is a supplier. Workspace-wide, no branch. Deactivated,
 * never deleted. Two active parties never share a `normalized_name`.
 */
export const parties = pgTable(
  "parties",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    displayName: text("display_name").notNull(),
    /** Trimmed, lower-case, single spaces: the search and duplicate key. */
    normalizedName: text("normalized_name").notNull(),
    partyType: text("party_type", { enum: ["COMPANY", "INDIVIDUAL"] })
      .notNull()
      .default("COMPANY"),
    /** The supplier role: the code of the company's SUPPLIER_TYPE category (0071). */
    supplierKind: text("supplier_kind"),
    contactName: text("contact_name"),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    town: text("town"),
    /** Where to find it, in words: "derrière la station Total". */
    locationNote: text("location_note"),
    active: boolean("active").notNull().default(true),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("parties_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("parties_ws_active_name_uq")
      .on(t.workspaceId, t.normalizedName)
      .where(sql`${t.active}`),
  ],
);

/**
 * Signed posting lines (§4.2). Immutable after insert (UPDATE/DELETE revoked
 * from routiq_app) except the period-assignment update at approval time, done
 * via the owner path inside the command transaction — corrections are new
 * negated rows via reversal entries. Sum of a POSTED entry's postings equals
 * the entry amount (command-layer invariant). activity_id, work_order_id and
 * person_id are the attribution dimensions: what a cost was for. A posting
 * carries at most one of each, and the work-order dimension is how labour and
 * parts costs reach the chronologie of the order that incurred them.
 */
export const financialPostings = pgTable(
  "financial_postings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    financialEntryId: uuid("financial_entry_id")
      .notNull()
      .references(() => financialEntries.id),
    lineNo: integer("line_no").notNull(),
    // Indexing copies of entry fields — kept in sync by the command layer.
    economicDate: date("economic_date").notNull(),
    postingPeriodId: uuid("posting_period_id").references(() => postingPeriods.id),
    direction: text("direction", { enum: ["REVENUE", "EXPENSE"] }).notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    assetId: uuid("asset_id").references(() => assets.id),
    activityId: uuid("activity_id").references((): AnyPgColumn => activities.id),
    workOrderId: uuid("work_order_id").references((): AnyPgColumn => workOrders.id),
    personId: uuid("person_id").references((): AnyPgColumn => persons.id),
    /** SIGNED minor units: reversals subtract, sums can't double-count. */
    amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
    assetAttribution: text("asset_attribution", { enum: ["DIRECT", "ALLOCATED"] })
      .notNull()
      .default("DIRECT"),
    activityAttribution: text("activity_attribution", { enum: ["DIRECT", "ALLOCATED"] })
      .notNull()
      .default("DIRECT"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("financial_postings_entry_line_uq").on(t.financialEntryId, t.lineNo),
    index("financial_postings_ws_asset_date_idx").on(t.workspaceId, t.assetId, t.economicDate),
    index("financial_postings_ws_period_idx").on(t.workspaceId, t.postingPeriodId),
    index("financial_postings_ws_activity_idx").on(t.workspaceId, t.activityId),
    index("financial_postings_ws_work_order_idx").on(t.workspaceId, t.workOrderId),
    index("financial_postings_ws_person_idx").on(t.workspaceId, t.personId),
  ],
);

/** Per-scope sequences for human-readable numbering (e.g. 'ENTRY:{branchId}:{year}', 'WORK_ORDER', 'ISSUE'). */
export const numberCounters = pgTable(
  "number_counters",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    scope: text("scope").notNull(),
    nextValue: bigint("next_value", { mode: "bigint" }).notNull().default(sql`1`),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.scope] })],
);

/*
 * ---------------------------------------------------------------------------
 * Activities (§3.1, §3.2) — the unit of work connecting movements, people,
 * revenue and cost. Composite tenant FKs, RLS policies, runtime grants, the
 * carrier-overlap EXCLUDE constraint and the place-or-text CHECKs live in the
 * migration; drizzle-kit generates only the base DDL.
 * ---------------------------------------------------------------------------
 */

/**
 * Driver, conductor, mechanic, clerk. Deliberately NOT a membership: §3.1 says a
 * person may exist without a login, and most drivers never get one. Compensation
 * postings attribute money here, so rows are created by an explicit command —
 * never resolved by name, because a typo would silently split one worker's pay.
 */
export const persons = pgTable(
  "persons",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Home depot. Cross-branch crewing is allowed; the activity's branch governs. */
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    displayName: text("display_name").notNull(),
    /** Operator's own staff number, if they use one. NULLs are distinct, so blanks don't collide. */
    personCode: text("person_code"),
    phone: text("phone"),
    defaultRole: text("default_role", {
      enum: ["DRIVER", "CONDUCTOR", "ASSISTANT", "RELIEF", "MECHANIC", "CLERK", "OTHER"],
    }),
    membershipId: uuid("membership_id").references(() => memberships.id),
    active: boolean("active").notNull().default(true),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("persons_ws_code_uq").on(t.workspaceId, t.personCode),
    index("persons_ws_branch_idx").on(t.workspaceId, t.branchId),
    // One login, one person (ADR-0010). `membership_id` is the current link,
    // which `link-person-login` and `unlink-person-login` alone write.
    uniqueIndex("persons_ws_membership_uq")
      .on(t.workspaceId, t.membershipId)
      .where(sql`${t.membershipId} is not null`),
  ],
);

/**
 * Every link between a Person and a login (#569), one row per period. A link
 * is ended, never rewritten: relinking ends the current row and opens a new
 * one, unlinking only ends it. `persons.membership_id` mirrors the open row.
 * Only `ended_at` and `ended_by_command_id` may be updated (migration 0047).
 */
export const personLogins = pgTable(
  "person_logins",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    personId: uuid("person_id")
      .notNull()
      .references(() => persons.id),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedByCommandId: uuid("ended_by_command_id").references(() => commands.id),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("person_logins_open_person_uq")
      .on(t.workspaceId, t.personId)
      .where(sql`${t.endedAt} is null`),
    uniqueIndex("person_logins_open_membership_uq")
      .on(t.workspaceId, t.membershipId)
      .where(sql`${t.endedAt} is null`),
  ],
);

/**
 * Reusable origins/destinations (§3.1) so route profitability doesn't degrade to
 * string matching. Resolved-or-created by normalized name inside the handler —
 * no command of its own; the vocabulary grows by use. Legs keep a free-text
 * fallback for ad-hoc stops.
 */
export const places = pgTable(
  "places",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    /** lower(trim(name)) — the resolve-or-create key, stored so the index is plain. */
    normalizedName: text("normalized_name").notNull(),
    placeType: text("place_type", {
      enum: ["CITY", "DEPOT", "CUSTOMER_SITE", "BORDER", "OTHER"],
    }),
    active: boolean("active").notNull().default(true),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("places_ws_normalized_uq").on(t.workspaceId, t.normalizedName)],
);

/**
 * A haulage job, scheduled journey, charter, or plant hire. Closing warns rather
 * than blocks (§3.4 inv. 6): `completeness_codes` records what was missing, using
 * the same vocabulary the command returns as warnings.
 *
 * With Scheduling (ADR-0012) a trip may be booked first: PLANNED, with no actual
 * start, then started into OPEN, or CANCELLED before it starts. The planned_*
 * columns are the plan, never the facts; segments and crew rows are written
 * only at start. CHECKs in migration 0045 tie each status to its dates.
 */
export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    activityNumber: text("activity_number").notNull(),
    /** categories.kind = 'ACTIVITY_TYPE'. */
    activityTypeId: uuid("activity_type_id")
      .notNull()
      .references(() => categories.id),
    templateCode: text("template_code", {
      enum: ["TRUCKING", "PASSENGER_TRANSPORT"],
    }).notNull(),
    templateVersion: integer("template_version").notNull().default(1),
    customValues: jsonb("custom_values")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    status: text("status", { enum: ["PLANNED", "OPEN", "CLOSED", "CANCELLED"] })
      .notNull()
      .default("OPEN"),
    /** NULL while OPEN; set once by close. */
    completeness: text("completeness", {
      enum: ["COMPLETE", "COMPLETE_WITH_EXCEPTIONS"],
    }),
    completenessCodes: text("completeness_codes")
      .array()
      .$type<ActivityCompletenessCode[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** Party entity deferred, same precedent as financial_entries.counterparty_name. */
    customerName: text("customer_name"),
    /** The number written on the paper waybill, when it differs from ours (§6). */
    clientReference: text("client_reference"),
    description: text("description"),
    plannedStartAt: timestamp("planned_start_at", { withTimezone: true }),
    plannedEndAt: timestamp("planned_end_at", { withTimezone: true }),
    /** Actual dates — the only completeness hard-block besides having a segment. */
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedByCommandId: uuid("closed_by_command_id").references(() => commands.id),
    /** The planned assignment (ADR-0012). Facts live in segments and crew rows. */
    plannedAssetId: uuid("planned_asset_id").references(() => assets.id),
    plannedDriverPersonId: uuid("planned_driver_person_id").references(() => persons.id),
    /** The planned route; it pre-fills the first leg and is not a leg. */
    plannedOriginPlaceId: uuid("planned_origin_place_id").references(() => places.id),
    plannedOriginText: text("planned_origin_text"),
    plannedDestinationPlaceId: uuid("planned_destination_place_id").references(() => places.id),
    plannedDestinationText: text("planned_destination_text"),
    /** Minor units of price_currency. A booking never posts; these pre-fill revenue. */
    agreedPriceMinor: bigint("agreed_price_minor", { mode: "bigint" }),
    amountToCollectMinor: bigint("amount_to_collect_minor", { mode: "bigint" }),
    priceCurrency: char("price_currency", { length: 3 }).notNull().default("XAF"),
    /** Kept if a late offline start revives the trip (ADR-0012 §5). */
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByCommandId: uuid("cancelled_by_command_id").references(() => commands.id),
    cancellationReason: text("cancellation_reason", { enum: TRIP_CANCELLATION_REASONS }),
    cancellationNote: text("cancellation_note"),
    /** Permanent facts written by start-planned-trip, like completeness_codes. */
    discrepancyCodes: text("discrepancy_codes")
      .array()
      .$type<TripDiscrepancyCode[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("activities_ws_number_uq").on(t.workspaceId, t.activityNumber),
    index("activities_ws_branch_started_idx").on(t.workspaceId, t.branchId, t.startedAt),
    index("activities_ws_status_idx").on(t.workspaceId, t.status),
    index("activities_ws_branch_planned_idx")
      .on(t.workspaceId, t.branchId, t.plannedStartAt)
      .where(sql`${t.status} IN ('PLANNED', 'OPEN')`),
    index("activities_ws_planned_asset_idx").on(t.workspaceId, t.plannedAssetId),
    index("activities_ws_planned_driver_idx").on(t.workspaceId, t.plannedDriverPersonId),
  ],
);

/**
 * Which asset carried the activity, and when. PRIMARY and SUBSTITUTE are both
 * carrier roles and cannot overlap in time — enforced by an EXCLUDE USING gist
 * constraint in the migration, not by handler discipline. TRAILER and RECOVERY
 * are concurrent by design and sit outside that predicate.
 */
export const activityAssetSegments = pgTable(
  "activity_asset_segments",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    activityId: uuid("activity_id")
      .notNull()
      .references(() => activities.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    role: text("role", {
      enum: ["PRIMARY", "TRAILER", "SUBSTITUTE", "RECOVERY"],
    }).notNull(),
    /** Set on the incoming segment of a handover, so "was there a substitution?" is one column. */
    substitutesSegmentId: uuid("substitutes_segment_id").references(
      (): AnyPgColumn => activityAssetSegments.id,
    ),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /** NULL = still running, and an unbounded range blocks any second carrier. */
    endedAt: timestamp("ended_at", { withTimezone: true }),
    startReadingId: uuid("start_reading_id").references((): AnyPgColumn => meterReadings.id),
    endReadingId: uuid("end_reading_id").references((): AnyPgColumn => meterReadings.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activity_segments_ws_activity_idx").on(t.workspaceId, t.activityId),
    index("activity_segments_ws_asset_started_idx").on(t.workspaceId, t.assetId, t.startedAt),
  ],
);

/** Crew participation (§3.1). The hook compensation postings hang off. */
export const activityPeople = pgTable(
  "activity_people",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    activityId: uuid("activity_id")
      .notNull()
      .references(() => activities.id),
    personId: uuid("person_id")
      .notNull()
      .references(() => persons.id),
    role: text("role", {
      enum: ["DRIVER", "CONDUCTOR", "ASSISTANT", "RELIEF", "MECHANIC", "OTHER"],
    }).notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("activity_people_activity_person_role_uq").on(
      t.activityId,
      t.personId,
      t.role,
    ),
    index("activity_people_ws_person_idx").on(t.workspaceId, t.personId),
  ],
);

/**
 * An ordered leg of an activity. Endpoints are a place reference OR free text —
 * a CHECK in the migration requires one of each pair (§3.1 ad-hoc stops).
 * Activities that never move (plant hire) simply have no legs; completeness
 * rules are per-template, so that is not an exception.
 */
export const movementLegs = pgTable(
  "movement_legs",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    activityId: uuid("activity_id")
      .notNull()
      .references(() => activities.id),
    /** The carrier segment that ran this leg (§3.2). */
    segmentId: uuid("segment_id").references(() => activityAssetSegments.id),
    legNo: integer("leg_no").notNull(),
    originPlaceId: uuid("origin_place_id").references(() => places.id),
    originText: text("origin_text"),
    destinationPlaceId: uuid("destination_place_id").references(() => places.id),
    destinationText: text("destination_text"),
    departedAt: timestamp("departed_at", { withTimezone: true }),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    /** Whole kilometres — pilot precision; odometers are read to the km. */
    distanceKm: integer("distance_km"),
    loadState: text("load_state", { enum: ["LADEN", "EMPTY", "PARTIAL"] }),
    passengerCount: integer("passenger_count"),
    customValues: jsonb("custom_values")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("movement_legs_activity_leg_uq").on(t.activityId, t.legNo),
    index("movement_legs_ws_activity_idx").on(t.workspaceId, t.activityId),
  ],
);

/**
 * Immutable odometer/engine-hour observation (§3.1). HOURS is not an afterthought:
 * anything that works standing still — excavator, generator, mixer — measures
 * hours, and that is the meter its service intervals run on. Corrections
 * supersede, never edit; UPDATE and DELETE are revoked from the runtime role.
 */
export const meterReadings = pgTable(
  "meter_readings",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    readingType: text("reading_type", { enum: ["ODOMETER", "HOURS"] }).notNull(),
    /** Kilometres or whole engine-hours, per readingType. */
    value: bigint("value", { mode: "bigint" }).notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    source: text("source", {
      enum: ["ACTIVITY_START", "ACTIVITY_END", "SUBSTITUTION", "MANUAL", "WORK_ORDER"],
    }).notNull(),
    activityId: uuid("activity_id").references(() => activities.id),
    supersededById: uuid("superseded_by_id").references((): AnyPgColumn => meterReadings.id),
    supersedeReason: text("supersede_reason"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("meter_readings_ws_asset_observed_idx").on(t.workspaceId, t.assetId, t.observedAt),
    uniqueIndex("meter_readings_superseded_uq").on(t.supersededById),
  ],
);

/**
 * Operational issue (Signalement): captures the initial report of a problem
 * with an asset. An issue is created offline (queueable) and may spawn one or
 * more work orders. State is derived from work orders and availability intervals,
 * never stored. Status column intentionally absent — the issue lifecycle is
 * implicit in its work orders and release-to-service decision.
 */
export const operationalIssues = pgTable(
  "operational_issues",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    /**
     * Per-workspace sequence (#608), drawn from number_counters when the
     * creating command commits; the uuid stays the key. The prefix ("OT-",
     * "WO-") is the client's words, never stored. Set once, never edited.
     */
    number: integer("number").notNull(),
    description: text("description").notNull(),
    safetyCritical: boolean("safety_critical").notNull(),
    category: text("category"),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
    /**
     * OPEN → RESOLVED | DISMISSED (#28), and back to OPEN only when the repair
     * behind it is sent back (below). No triage state: what happens next — a work order, a dismissal, nothing yet — is an attribute of the
     * issue's surroundings, not a status. The report columns above never move,
     * except `safety_critical`, which change-issue-severity sets while the
     * issue is OPEN (#96); its audit events keep every earlier value.
     */
    status: text("status", { enum: ["OPEN", "RESOLVED", "DISMISSED"] })
      .notNull()
      .default("OPEN"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolutionNote: text("resolution_note"),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    dismissReason: text("dismiss_reason"),
    /**
     * Who is on it (take-issue, #885), and since when: both set or both null
     * (a CHECK in migration 0070).
     * It reserves nothing, and stays after the problem closes as who dealt
     * with it; the audit events keep everyone who was on it before.
     */
    takenByPrincipalId: uuid("taken_by_principal_id").references(() => principals.id),
    takenAt: timestamp("taken_at", { withTimezone: true }),
    /**
     * The last time a repair of this problem was sent back (#764, #885): when,
     * why, which order, and by which command, whose photos show it. All set or
     * all null (a CHECK in migration 0070), and never cleared: a repair
     * finished after `sent_back_at` answers it, one finished before does not.
     */
    sentBackAt: timestamp("sent_back_at", { withTimezone: true }),
    sentBackReason: text("sent_back_reason"),
    sentBackWorkOrderId: uuid("sent_back_work_order_id"),
    sentBackByCommandId: uuid("sent_back_by_command_id"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    index("operational_issues_ws_asset_idx").on(t.workspaceId, t.assetId),
    uniqueIndex("operational_issues_ws_number_uq").on(t.workspaceId, t.number),
  ],
);

/**
 * Maintenance work order (Ordre de travail): planned work to address an issue
 * or preventive maintenance. The owner's state machine (#28): creation lands
 * APPROVED (auto band) or SUBMITTED; SUBMITTED → APPROVED | REJECTED; APPROVED
 * is open work and the only state costs attach to; completion lands COMPLETED
 * or COMPLETION_SUBMITTED, whose rejection returns to APPROVED; CANCELLED from
 * any non-terminal state. COMPLETED, REJECTED and CANCELLED never reopen. An
 * issue may spawn multiple work orders; cancellation does not delete — it
 * records a reason and opens the door for a new order on the same issue.
 * Composite tenant FKs put the work order, its asset and its linked issue in one
 * workspace; that the issue names the same asset is a handler check, not a
 * structural one.
 */
export const workOrders = pgTable(
  "work_orders",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    issueId: uuid("issue_id").references((): AnyPgColumn => operationalIssues.id),
    /**
     * Per-workspace sequence (#608), drawn from number_counters when the
     * creating command commits; the uuid stays the key. The prefix ("OT-",
     * "WO-") is the client's words, never stored. Set once, never edited.
     */
    number: integer("number").notNull(),
    description: text("description").notNull(),
    /**
     * Plain `text` with no CHECK, as Drizzle emits it; the value set is held by
     * the handlers. 0027 renamed the pre-#28 values in place.
     */
    status: text("status", {
      enum: [
        "SUBMITTED",
        "APPROVED",
        "COMPLETION_SUBMITTED",
        "COMPLETED",
        "REJECTED",
        "CANCELLED",
      ],
    })
      .notNull()
      .default("APPROVED"),
    expectedCostMinor: bigint("expected_cost_minor", { mode: "bigint" }),
    currency: char("currency", { length: 3 }).notNull().default("XAF"),
    /**
     * The amount a complete-work-order v1 close typed (#81). The closer's
     * declaration only: it never reached the books, and the order's actual cost
     * is derived from its cost lines on read. NULL for every v2 close.
     */
    declaredCostMinor: bigint("declared_cost_minor", { mode: "bigint" }),
    /**
     * What the closer said about the cost at completion: LINES, NO_COST or
     * INVOICE_PENDING. Plain `text` like `status`; the value set is held by
     * the contract. NULL before completion and for v1 closes.
     */
    costOutcome: text("cost_outcome", { enum: ["LINES", "NO_COST", "INVOICE_PENDING"] }),
    summary: text("summary"),
    /**
     * The completion's resolve-the-issue flag, held with the other completion
     * facts while COMPLETION_SUBMITTED waits for review, and acted on when the
     * completion is approved.
     */
    resolveLinkedIssue: boolean("resolve_linked_issue").notNull().default(false),
    cancelReason: text("cancel_reason"),
    rejectReason: text("reject_reason"),
    /** The last completion sent back; the workshop reads it before resubmitting. */
    completionRejectReason: text("completion_reject_reason"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    index("work_orders_ws_asset_idx").on(t.workspaceId, t.assetId),
    index("work_orders_ws_status_idx").on(t.workspaceId, t.status),
    uniqueIndex("work_orders_ws_number_uq").on(t.workspaceId, t.number),
  ],
);

/**
 * Asset availability interval: tracks when an asset transitions to UNAVAILABLE
 * due to safety-critical issues and when it is released back to service.
 * At most one open interval per (workspace_id, asset_id) enforced via PARTIAL
 * UNIQUE constraint. An asset is implicitly AVAILABLE unless it holds an open
 * interval; this separation from lifecycle_status is deliberate (§3 invariants).
 * closed_by_command_id is the release-asset-to-service decision, which requires
 * approval; created_by_command_id tracks the opener (usually report-issue).
 */
export const assetAvailabilityIntervals = pgTable(
  "asset_availability_intervals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    openedByIssueId: uuid("opened_by_issue_id")
      .notNull()
      .references((): AnyPgColumn => operationalIssues.id),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedByCommandId: uuid("closed_by_command_id").references(() => commands.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    index("asset_availability_intervals_ws_asset_idx").on(t.workspaceId, t.assetId),
    uniqueIndex("asset_availability_intervals_open_per_asset_uq")
      .on(t.workspaceId, t.assetId)
      .where(sql`${t.closedAt} IS NULL`),
  ],
);

/**
 * A free-text annotation on a record (§3.1). Append-only: UPDATE and DELETE are
 * not granted, so a correction is another note. v1 annotates assets only, and
 * `asset_id` is the exclusive arc the composite tenant FK hangs off — a CHECK
 * in the migration ties it to `entity_id` — so a note can never point into
 * another workspace. `author_membership_id` is the member who wrote it.
 */
export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    entityType: text("entity_type", { enum: NOTE_ENTITY_TYPES }).notNull(),
    entityId: uuid("entity_id").notNull(),
    assetId: uuid("asset_id").references(() => assets.id),
    authorMembershipId: uuid("author_membership_id")
      .notNull()
      .references(() => memberships.id),
    /**
     * The author's role when the note was written (#98): a note from Direction
     * waits in the vehicle's To-do until someone acknowledges it. Stored, not
     * read off the membership, so a later role change does not move old notes
     * in or out of the To-do. Notes written before 0043 took the role their
     * author held then.
     */
    authorRole: text("author_role", { enum: ROLES }).notNull(),
    body: text("body").notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notes_ws_entity_created_idx").on(t.workspaceId, t.entityType, t.entityId, t.createdAt),
    uniqueIndex("notes_ws_id_uq").on(t.workspaceId, t.id),
  ],
);

/**
 * Someone saw a note from Direction (#98), written by acknowledge-note.
 * Append-only and one per note: the note leaves the To-do with "Seen by" the
 * first member who acknowledged it, and a later acknowledgement adds nothing.
 * The note itself is never touched.
 */
export const noteAcknowledgements = pgTable(
  "note_acknowledgements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    noteId: uuid("note_id")
      .notNull()
      .references(() => notes.id),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("note_acknowledgements_ws_note_uq").on(t.workspaceId, t.noteId)],
);

/**
 * A change to the entry approval chain that members must be told about (#422).
 * Written by `update-approval-threshold` beside its audit event, and once per
 * workspace by migration 0039 for the release that changed the chain (0038):
 * a migration cannot write a command receipt or an audit event, so that row
 * carries no `created_by_command_id` and names no member. Append-only.
 * `affected_roles` are the roles whose own entries the change moved.
 */
export const approvalRuleChanges = pgTable(
  "approval_rule_changes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    affectedRoles: text("affected_roles", { enum: ROLES }).array().notNull(),
    createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("approval_rule_changes_ws_id_uq").on(t.workspaceId, t.id),
    index("approval_rule_changes_ws_changed_idx").on(t.workspaceId, t.changedAt),
  ],
);

/**
 * A member's acknowledgement of one approval-rule change, written by
 * `acknowledge-approval-rules`. Append-only; one per member and change.
 */
export const approvalRuleAcknowledgements = pgTable(
  "approval_rule_acknowledgements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    changeId: uuid("change_id")
      .notNull()
      .references(() => approvalRuleChanges.id),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("approval_rule_acknowledgements_ws_member_change_uq").on(
      t.workspaceId,
      t.membershipId,
      t.changeId,
    ),
  ],
);

/**
 * Company-wide settings that belong to no module (#669), one row per
 * workspace, written by `set-summary-schedule` and the company's name,
 * logo and theme commands (#889). No row means every default:
 * the first change inserts it. `updated_by_command_id` names the last change;
 * the audit trail keeps every one.
 */
export const companySettings = pgTable("company_settings", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id),
  summarySchedule: text("summary_schedule", { enum: SUMMARY_SCHEDULES })
    .notNull()
    .default("MONDAY_AND_MONTH_START"),
  /** The company's current logo; null shows ROUTIQ's. */
  logoArtifactId: uuid("logo_artifact_id").references(() => sourceArtifacts.id),
  /** The company's theme; null while nobody has chosen, which looks like ROUTIQ. */
  theme: text("theme", { enum: COMPANY_THEMES }),
  createdByCommandId: uuid("created_by_command_id")
    .notNull()
    .references(() => commands.id),
  updatedByCommandId: uuid("updated_by_command_id")
    .notNull()
    .references(() => commands.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  rowVersion: integer("row_version").notNull().default(1),
});

/**
 * A person's own dashboards (#770): a name and rows of widgets, saved by
 * `save-my-dashboard` and read back by `GET /v1/dashboards/mine` on any
 * device. The owner is the member who saved it; nobody else reads or changes
 * it. `remove-my-dashboard` stamps `removed_at` and the row stays, like every
 * record a command wrote (§10).
 */
export const dashboards = pgTable(
  "dashboards",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id),
    name: text("name").notNull(),
    rows: jsonb("rows").$type<DashboardRowData[]>().notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    updatedByCommandId: uuid("updated_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("dashboards_ws_id_uq").on(t.workspaceId, t.id),
    index("dashboards_ws_owner_idx").on(t.workspaceId, t.ownerPrincipalId, t.createdAt),
  ],
);

/**
 * How a person arranged the Dashboard (#883): one row per member, saved by
 * `arrange-my-dashboard` and read back by `GET /v1/dashboards/layout`. `cards`
 * is null once they went back to the standard dashboard of their role.
 */
export const dashboardLayouts = pgTable(
  "dashboard_layouts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    ownerPrincipalId: uuid("owner_principal_id")
      .notNull()
      .references(() => principals.id),
    cards: jsonb("cards").$type<PlacedCard[]>(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    updatedByCommandId: uuid("updated_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("dashboard_layouts_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("dashboard_layouts_ws_owner_uq").on(t.workspaceId, t.ownerPrincipalId),
  ],
);

/**
 * Field telemetry from the web app (ADR-0011). Its own schema because it is
 * measurement, not business state: no command writes it, no read serves it to
 * a tenant, and the runtime role may only INSERT (plus DELETE of expired rows,
 * which needs SELECT on `received_at` alone). Operators read it with the owner
 * role through `pnpm observe`.
 */
export const telemetry = pgSchema("telemetry");

export const telemetryEvents = telemetry.table(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** From the session that sent it; null before sign-in. Goes with its workspace. */
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    /** The sender's role, never who they are. */
    role: text("role"),
    sessionId: uuid("session_id").notNull(),
    kind: text("kind", { enum: ["session", "error", "vital", "journey"] }).notNull(),
    /** Journey or vital name, or the error's source. */
    name: text("name"),
    /** Journey duration (ms) or vital value. */
    value: doublePrecision("value"),
    serverMs: doublePrecision("server_ms"),
    outcome: text("outcome"),
    route: text("route").notNull(),
    appVersion: text("app_version").notNull(),
    message: text("message"),
    stack: text("stack"),
    /** Groups the same error across sessions: hash of the message shape and first app frame. */
    fingerprint: text("fingerprint"),
    device: jsonb("device"),
    detail: jsonb("detail"),
  },
  (t) => [
    index("telemetry_events_received_idx").on(t.receivedAt),
    index("telemetry_events_kind_name_idx").on(t.kind, t.name, t.receivedAt),
  ],
);

/**
 * Our own staff's sign-in to the Console (ADR-0020). Its own schema because it
 * belongs to no company: no command writes it, `routiq_app` cannot use it, and
 * `db/console-grants.test.ts` lists what the Console's role may do here.
 * Every write goes through `auth/operators.ts`.
 */
export const platform = pgSchema("platform");

/** One named account per person. A reset keeps the row; a disabled one is never reopened. */
export const operators = platform.table(
  "operators",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The VENDOR_OPERATOR principal that signs this person's module changes. */
    principalId: uuid("principal_id")
      .notNull()
      .unique()
      .references(() => principals.id),
    username: text("username").notNull(),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash"),
    /** Encrypted with the Console's key (`auth/totp.ts`), so a copy of the database gives no codes. */
    totpSecret: text("totp_secret"),
    /** The 30-second step of the last accepted code: that code and older ones are refused. */
    totpLastStep: bigint("totp_last_step", { mode: "number" }),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    /** Wrong codes of the last 30 days. A good sign-in does not clear them. */
    wrongCodesAt: timestamp("wrong_codes_at", { withTimezone: true })
      .array()
      .notNull()
      .default(sql`'{}'::timestamptz[]`),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** Null until the person finishes the setup link, and again after a reset. */
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    setupTokenHash: text("setup_token_hash").unique(),
    setupExpiresAt: timestamp("setup_expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("operators_username_uq")
      .on(t.username)
      .where(sql`${t.disabledAt} is null`),
    check(
      "operators_activated_check",
      sql`${t.activatedAt} is null or (${t.passwordHash} is not null and ${t.totpSecret} is not null)`,
    ),
  ],
);

/** The step between the password and the code. It opens nothing. */
export const operatorChallenges = platform.table("operator_challenges", {
  id: uuid("id").primaryKey().defaultRandom(),
  operatorId: uuid("operator_id")
    .notNull()
    .references(() => operators.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const operatorSessions = platform.table("operator_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  operatorId: uuid("operator_id")
    .notNull()
    .references(() => operators.id),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

export const OPERATOR_EVENT_KINDS = [
  "ACCOUNT_CREATED",
  "ACCOUNT_RESET",
  "ACCOUNT_DISABLED",
  "SETUP_COMPLETED",
  "PASSWORD_REFUSED",
  "CODE_REFUSED",
  "ACCOUNT_LOCKED",
  "ACCOUNT_CLOSED",
  "SIGNED_IN",
  "SIGNED_OUT",
] as const;

/** Append-only: `routiq_console` may add a line and can neither read, edit nor remove one. */
export const operatorEvents = platform.table(
  "operator_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    operatorId: uuid("operator_id")
      .notNull()
      .references(() => operators.id),
    kind: text("kind", { enum: OPERATOR_EVENT_KINDS }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("operator_events_operator_idx").on(t.operatorId, t.occurredAt)],
);

/**
 * A magasin (Stock spec, docs/specs/stock.md): where parts are kept, under a
 * branch. One default "Magasin principal" per branch, created the first time a
 * command needs it (`ensureDefaultStockLocation`) inside that command's
 * transaction, and by migration 0054 for every branch of a workspace that had
 * INVENTORY on. No command creates a second one yet. Rows the migration made
 * carry no command.
 */
export const stockLocations = pgTable(
  "stock_locations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("stock_locations_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("stock_locations_ws_branch_default_uq")
      .on(t.workspaceId, t.branchId)
      .where(sql`${t.isDefault}`),
  ],
);

/**
 * A part (Article, docs/specs/stock.md, #753). Belongs to the workspace, not a
 * branch: every magasin stocks the same parts. `name_key` is the name trimmed,
 * without case or accents (`inventoryItemNameKey` in @routiq/contracts); it is
 * unique per workspace and is what the search matches. Deactivated, never
 * deleted.
 */
export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    /** A category of kind PART_CATEGORY. */
    categoryId: uuid("category_id").references(() => categories.id),
    unit: text("unit", { enum: INVENTORY_UNITS }).notNull(),
    /** Unused until low-stock alerts. */
    minimumQuantity: integer("minimum_quantity"),
    active: boolean("active").notNull().default(true),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("inventory_items_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("inventory_items_ws_name_key_uq").on(t.workspaceId, t.nameKey),
  ],
);

/**
 * The quantity and value ledger of the stores (docs/specs/stock.md, #757).
 * Append-only: routiq_app has no UPDATE or DELETE on it (migration 0055). A
 * receipt is taken back by a RECEIPT_REVERSAL row that names it, at most once
 * (`stock_movements_reverses_uq`); the original stays. Quantity and value are
 * SIGNED, so a store's balance is the sum of its rows.
 */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Per workspace, from number_counters ('STOCK_MOVEMENT'), gap-free. */
    movementNumber: integer("movement_number").notNull(),
    kind: text("kind", { enum: STOCK_MOVEMENT_KINDS }).notNull(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => stockLocations.id),
    /** Signed whole units of the part's unit. */
    quantity: integer("quantity").notNull(),
    /** Signed XAF (exponent 0). A receipt's value is quantity × unit price, exactly. */
    valueMinor: bigint("value_minor", { mode: "bigint" }).notNull(),
    currency: char("currency", { length: 3 }).notNull().default("XAF"),
    economicDate: date("economic_date").notNull(),
    /** NEGATIVE_BALANCE when the movement took the balance below zero. */
    flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
    reversesMovementId: uuid("reverses_movement_id").references((): AnyPgColumn => stockMovements.id),
    /** The receipt's invoice in Money; null for a movement worth 0. */
    financialEntryId: uuid("financial_entry_id").references(() => financialEntries.id),
    assetId: uuid("asset_id").references(() => assets.id),
    workOrderId: uuid("work_order_id").references(() => workOrders.id),
    reasonCode: text("reason_code"),
    reasonText: text("reason_text"),
    /**
     * The supplier picked from the list (receive-stock v2, ADR-0016); null when
     * the name was typed. Composite tenant FK `(workspace_id, party_id)` in
     * migration 0062.
     */
    partyId: uuid("party_id").references(() => parties.id),
    /** The supplier's name when the receipt was recorded. */
    supplierName: text("supplier_name"),
    /**
     * The delivery line these goods came in on (migration 0064); null for a
     * receipt without an order. Its entry in Money is the whole delivery's,
     * shared with the delivery's other lines, and never an invoice.
     */
    purchaseReceiptLineId: uuid("purchase_receipt_line_id").references((): AnyPgColumn => purchaseReceiptLines.id),
    /**
     * The transfer line these units left or arrived on (migration 0065). A
     * TRANSFER_IN into the source store is units that came back.
     */
    transferOrderLineId: uuid("transfer_order_line_id").references((): AnyPgColumn => transferOrderLines.id),
    warrantyStartDate: date("warranty_start_date"),
    warrantyEndDate: date("warranty_end_date"),
    warrantyKmLimit: integer("warranty_km_limit"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("stock_movements_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("stock_movements_ws_number_uq").on(t.workspaceId, t.movementNumber),
    // A receipt is reversed at most once; an issue takes as many partial
    // returns as it has parts out (#758), each naming it.
    uniqueIndex("stock_movements_reverses_uq")
      .on(t.workspaceId, t.reversesMovementId)
      .where(sql`${t.kind} = 'RECEIPT_REVERSAL'`),
    uniqueIndex("stock_movements_purchase_receipt_line_uq").on(t.workspaceId, t.purchaseReceiptLineId),
    // A line leaves the source store once, however many times it arrives.
    uniqueIndex("stock_movements_transfer_out_uq")
      .on(t.workspaceId, t.transferOrderLineId)
      .where(sql`${t.kind} = 'TRANSFER_OUT'`),
    index("stock_movements_ws_transfer_line_idx").on(t.workspaceId, t.transferOrderLineId),
    index("stock_movements_ws_reverses_idx").on(t.workspaceId, t.reversesMovementId),
    index("stock_movements_ws_item_date_idx").on(t.workspaceId, t.itemId, t.economicDate),
    index("stock_movements_ws_work_order_idx").on(t.workspaceId, t.workOrderId),
  ],
);

/**
 * One row per part and store: a cache of its movements, written by the same
 * command in the same transaction, never on its own. The arithmetic is
 * `packages/domain/src/stock-valuation.ts`: a ratio, never a stored average.
 */
export const stockBuckets = pgTable(
  "stock_buckets",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => stockLocations.id),
    qtyOnHand: bigint("qty_on_hand", { mode: "bigint" }).notNull().default(sql`0`),
    totalValueMinor: bigint("total_value_minor", { mode: "bigint" }).notNull().default(sql`0`),
    lastUnitCostMinor: bigint("last_unit_cost_minor", { mode: "bigint" }).notNull().default(sql`0`),
    currency: char("currency", { length: 3 }).notNull().default("XAF"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.itemId, t.locationId] })],
);


/**
 * A count of one part in one store (docs/specs/stock.md, #759). The system
 * quantity at the time of the count is kept beside what was counted. A count
 * that differs waits SUBMITTED, and the balance holds no undecided figure:
 * only approval writes the ADJUSTMENT movement. A count equal to the system
 * is APPROVED at once, with no movement. Decided once; the row is never
 * deleted.
 *
 * Owner decision (#843, 2026-12-17): `bucket_row_version` is the
 * store balance's `row_version` when the count was made. Approval is refused
 * with STOCK_COUNT_STALE when the balance has moved since (or when the
 * version is null, for counts made before migration 0060), so an approval
 * never overwrites movements made after the count.
 */
export const stockCounts = pgTable(
  "stock_counts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    locationId: uuid("location_id")
      .notNull()
      .references(() => stockLocations.id),
    countedQuantity: integer("counted_quantity").notNull(),
    systemQuantity: integer("system_quantity").notNull(),
    /** The balance's row_version at count time; null for counts made before 0060 (#843). */
    bucketRowVersion: integer("bucket_row_version"),
    reasonCode: text("reason_code", { enum: STORED_STOCK_COUNT_REASONS }),
    reasonText: text("reason_text"),
    status: text("status", { enum: STOCK_COUNT_STATUSES }).notNull(),
    countedByPrincipalId: uuid("counted_by_principal_id")
      .notNull()
      .references(() => principals.id),
    /** The counter's role when they counted: Direction decides only an Administrateur's count. */
    countedByRole: text("counted_by_role", { enum: ROLES }).notNull(),
    decidedByPrincipalId: uuid("decided_by_principal_id").references(() => principals.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    rejectedReason: text("rejected_reason"),
    adjustmentMovementId: uuid("adjustment_movement_id").references(() => stockMovements.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("stock_counts_ws_id_uq").on(t.workspaceId, t.id),
    index("stock_counts_ws_status_created_idx").on(t.workspaceId, t.status, t.createdAt),
    index("stock_counts_ws_item_idx").on(t.workspaceId, t.itemId),
    uniqueIndex("stock_counts_ws_adjustment_uq").on(t.workspaceId, t.adjustmentMovementId),
  ],
);

/**
 * A purchase order (docs/specs/stock-management.md): one supplier, one store.
 * What was asked for lives in its revisions, so a corrected order keeps its
 * number and its first version. Its status is computed, never stored: from the
 * latest revision and the cancellation. `row_version` moves with every change
 * to the order or its revisions, so a decision made on an old page is refused.
 */
export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    orderNumber: integer("order_number").notNull(),
    /** Who first asked for it; a corrected revision has its own submitter. */
    requesterPrincipalId: uuid("requester_principal_id")
      .notNull()
      .references(() => principals.id),
    branchId: uuid("branch_id")
      .notNull()
      .references(() => branches.id),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stockLocations.id),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByPrincipalId: uuid("cancelled_by_principal_id").references(() => principals.id),
    cancelReason: text("cancel_reason"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("purchase_orders_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("purchase_orders_ws_number_uq").on(t.workspaceId, t.orderNumber),
    index("purchase_orders_ws_created_idx").on(t.workspaceId, t.createdAt, t.id),
    index("purchase_orders_ws_branch_idx").on(t.workspaceId, t.branchId),
  ],
);

/**
 * One version of an order: the supplier and the lines somebody submitted. Only
 * the decision on it is ever written afterwards. At most one waits per order.
 */
export const purchaseOrderRevisions = pgTable(
  "purchase_order_revisions",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    revisionNo: integer("revision_no").notNull(),
    partyId: uuid("party_id")
      .notNull()
      .references(() => parties.id),
    /** The supplier's name when this was submitted; renaming it later changes no order. */
    supplierName: text("supplier_name").notNull(),
    state: text("state", { enum: PURCHASE_REVISION_STATES }).notNull(),
    totalMinor: bigint("total_minor", { mode: "bigint" }).notNull(),
    submittedByPrincipalId: uuid("submitted_by_principal_id")
      .notNull()
      .references(() => principals.id),
    decidedByPrincipalId: uuid("decided_by_principal_id").references(() => principals.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionKind: text("decision_kind", { enum: PURCHASE_DECISION_KINDS }),
    decisionNote: text("decision_note"),
    rejectedReason: text("rejected_reason"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("purchase_order_revisions_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("purchase_order_revisions_order_no_uq").on(t.workspaceId, t.orderId, t.revisionNo),
    uniqueIndex("purchase_order_revisions_waiting_uq")
      .on(t.workspaceId, t.orderId)
      .where(sql`state = 'SUBMITTED'`),
  ],
);

/**
 * The lines of one revision, never edited: a correction is a new revision.
 * `line_key` names the same line across revisions, so a receipt keeps pointing
 * at it.
 */
export const purchaseOrderLines = pgTable(
  "purchase_order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => purchaseOrderRevisions.id),
    lineKey: uuid("line_key").notNull(),
    lineNo: integer("line_no").notNull(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    quantity: integer("quantity").notNull(),
    unitPriceMinor: bigint("unit_price_minor", { mode: "bigint" }).notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("purchase_order_lines_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("purchase_order_lines_revision_key_uq").on(t.workspaceId, t.revisionId, t.lineKey),
    index("purchase_order_lines_ws_item_idx").on(t.workspaceId, t.itemId),
  ],
);

/**
 * One delivery against an order, never edited. It keeps the revision in force
 * when the server recorded it, whose prices its goods entered the store at,
 * and the one entry in Money that says they are received and not invoiced:
 * null when nothing was accepted or what was accepted is worth 0.
 */
export const purchaseReceipts = pgTable(
  "purchase_receipts",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    orderId: uuid("order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => purchaseOrderRevisions.id),
    storeId: uuid("store_id")
      .notNull()
      .references(() => stockLocations.id),
    receivedByPrincipalId: uuid("received_by_principal_id")
      .notNull()
      .references(() => principals.id),
    economicDate: date("economic_date").notNull(),
    deliveryNoteNumber: text("delivery_note_number"),
    allocationEntryId: uuid("allocation_entry_id").references(() => financialEntries.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("purchase_receipts_ws_id_uq").on(t.workspaceId, t.id),
    index("purchase_receipts_ws_order_idx").on(t.workspaceId, t.orderId, t.createdAt),
  ],
);

/**
 * What of one order line went into the store on one delivery. The movement
 * that put it there names this row, so the two cannot disagree.
 */
export const purchaseReceiptLines = pgTable(
  "purchase_receipt_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => purchaseReceipts.id),
    /** The order line, by the key it keeps across revisions. */
    lineKey: uuid("line_key").notNull(),
    acceptedQty: integer("accepted_qty").notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("purchase_receipt_lines_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("purchase_receipt_lines_receipt_key_uq").on(t.workspaceId, t.receiptId, t.lineKey),
  ],
);

/** What came with a delivery and stayed the supplier's, with the reason. It moved no stock. */
export const purchaseReceiptRefusals = pgTable(
  "purchase_receipt_refusals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    receiptId: uuid("receipt_id")
      .notNull()
      .references(() => purchaseReceipts.id),
    lineNo: integer("line_no").notNull(),
    /** Null for goods the order never asked for. */
    lineKey: uuid("line_key"),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    quantity: integer("quantity").notNull(),
    reason: text("reason", { enum: PURCHASE_REFUSAL_REASONS }).notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("purchase_receipt_refusals_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("purchase_receipt_refusals_receipt_line_uq").on(t.workspaceId, t.receiptId, t.lineNo),
  ],
);

/**
 * Stock asked to go from one branch's store to another's
 * (docs/specs/stock-management.md, "Transfer orders"). Its status is computed:
 * the decision, the cancellation and the one dispatch are here, the units still
 * in transit follow from its movements and settlements.
 */
export const transferOrders = pgTable(
  "transfer_orders",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    /** Per workspace, from number_counters ('TRANSFER_ORDER'), gap-free. */
    transferNumber: integer("transfer_number").notNull(),
    requesterPrincipalId: uuid("requester_principal_id")
      .notNull()
      .references(() => principals.id),
    sourceBranchId: uuid("source_branch_id")
      .notNull()
      .references(() => branches.id),
    sourceStoreId: uuid("source_store_id")
      .notNull()
      .references(() => stockLocations.id),
    destinationBranchId: uuid("destination_branch_id")
      .notNull()
      .references(() => branches.id),
    destinationStoreId: uuid("destination_store_id")
      .notNull()
      .references(() => stockLocations.id),
    /** Null while it waits for the source branch. */
    approved: boolean("approved"),
    decidedByPrincipalId: uuid("decided_by_principal_id").references(() => principals.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** The approver's note, or why it was refused. */
    decisionNote: text("decision_note"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelledByPrincipalId: uuid("cancelled_by_principal_id").references(() => principals.id),
    cancelReason: text("cancel_reason"),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    dispatchedByPrincipalId: uuid("dispatched_by_principal_id").references(() => principals.id),
    dispatchDate: date("dispatch_date"),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    rowVersion: integer("row_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transfer_orders_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("transfer_orders_ws_number_uq").on(t.workspaceId, t.transferNumber),
    index("transfer_orders_ws_created_idx").on(t.workspaceId, t.createdAt, t.id),
    index("transfer_orders_ws_source_idx").on(t.workspaceId, t.sourceBranchId),
    index("transfer_orders_ws_destination_idx").on(t.workspaceId, t.destinationBranchId),
  ],
);

/** One part of a transfer, as asked and approved, never edited. */
export const transferOrderLines = pgTable(
  "transfer_order_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => transferOrders.id),
    lineKey: uuid("line_key").notNull(),
    lineNo: integer("line_no").notNull(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => inventoryItems.id),
    quantity: integer("quantity").notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("transfer_order_lines_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("transfer_order_lines_transfer_key_uq").on(t.workspaceId, t.transferId, t.lineKey),
    index("transfer_order_lines_ws_item_idx").on(t.workspaceId, t.itemId),
  ],
);

/**
 * A line the one dispatch loaded: the movement that took its units out, whose
 * value they are carried at (null when none could leave), and what was loaded
 * beyond that. A line left out has no row.
 */
export const transferDispatchLines = pgTable(
  "transfer_dispatch_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    transferLineId: uuid("transfer_line_id")
      .notNull()
      .references(() => transferOrderLines.id),
    movementId: uuid("movement_id").references(() => stockMovements.id),
    excessQty: integer("excess_qty").notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("transfer_dispatch_lines_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("transfer_dispatch_lines_line_uq").on(t.workspaceId, t.transferLineId),
    uniqueIndex("transfer_dispatch_lines_movement_uq").on(t.workspaceId, t.movementId),
  ],
);

/** One arrival counted at the destination, never edited, with its two entries in Money (null when worth 0). */
export const transferConfirmations = pgTable(
  "transfer_confirmations",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => transferOrders.id),
    confirmedByPrincipalId: uuid("confirmed_by_principal_id")
      .notNull()
      .references(() => principals.id),
    economicDate: date("economic_date").notNull(),
    sourceEntryId: uuid("source_entry_id").references(() => financialEntries.id),
    destinationEntryId: uuid("destination_entry_id").references(() => financialEntries.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transfer_confirmations_ws_id_uq").on(t.workspaceId, t.id),
    index("transfer_confirmations_ws_transfer_idx").on(t.workspaceId, t.transferId, t.createdAt),
  ],
);

/**
 * What was counted of one line on one confirmation: the movement that took it
 * into the store (null when none was still in transit) and what was above it.
 */
export const transferConfirmationLines = pgTable(
  "transfer_confirmation_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    confirmationId: uuid("confirmation_id")
      .notNull()
      .references(() => transferConfirmations.id),
    transferLineId: uuid("transfer_line_id")
      .notNull()
      .references(() => transferOrderLines.id),
    movementId: uuid("movement_id").references(() => stockMovements.id),
    excessQty: integer("excess_qty").notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
  },
  (t) => [
    uniqueIndex("transfer_confirmation_lines_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("transfer_confirmation_lines_line_uq").on(t.workspaceId, t.confirmationId, t.transferLineId),
    uniqueIndex("transfer_confirmation_lines_movement_uq").on(t.workspaceId, t.movementId),
  ],
);

/** What became of units that never arrived: back in the source store by a movement, or written off by an entry. */
export const transferSettlements = pgTable(
  "transfer_settlements",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => transferOrders.id),
    transferLineId: uuid("transfer_line_id")
      .notNull()
      .references(() => transferOrderLines.id),
    outcome: text("outcome", { enum: TRANSFER_SETTLEMENT_OUTCOMES }).notNull(),
    quantity: integer("quantity").notNull(),
    valueMinor: bigint("value_minor", { mode: "bigint" }).notNull(),
    reason: text("reason").notNull(),
    settledByPrincipalId: uuid("settled_by_principal_id")
      .notNull()
      .references(() => principals.id),
    economicDate: date("economic_date").notNull(),
    movementId: uuid("movement_id").references(() => stockMovements.id),
    entryId: uuid("entry_id").references(() => financialEntries.id),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("transfer_settlements_ws_id_uq").on(t.workspaceId, t.id),
    index("transfer_settlements_ws_transfer_idx").on(t.workspaceId, t.transferId, t.createdAt),
  ],
);

/**
 * Work the server does outside a request (ADR-0022). Holds ids only, never a
 * name, an amount or a message. Written by jobs/queue.ts alone.
 */
export const backgroundJobs = pgTable(
  "background_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text("kind").notNull(),
    /** The record the job is about; its table follows from the kind. */
    subjectId: uuid("subject_id").notNull(),
    onceKey: text("once_key"),
    exclusiveKey: text("exclusive_key"),
    runAfter: timestamp("run_after", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    /** NULL for scheduled work, which no command caused. */
    createdByCommandId: uuid("created_by_command_id").references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("background_jobs_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("background_jobs_once_uq").on(t.workspaceId, t.kind, t.onceKey),
    uniqueIndex("background_jobs_exclusive_uq")
      .on(t.workspaceId, t.exclusiveKey)
      .where(sql`finished_at is null and failed_at is null`),
    index("background_jobs_due_idx")
      .on(t.kind, t.runAfter)
      .where(sql`finished_at is null and failed_at is null`),
  ],
);

/**
 * A file a company brings and what the person decided about it (ADR-0021).
 * What each row becomes is worked out on every read, never stored here.
 */
export const imports = pgTable(
  "imports",
  {
    id: uuid("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    kind: text("kind").notNull(),
    artifactId: uuid("artifact_id")
      .notNull()
      .references(() => sourceArtifacts.id),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    status: text("status", { enum: ["DRAFT", "CONFIRMED", "DISCARDED"] })
      .notNull()
      .default("DRAFT"),
    /** Answers given once for the whole file, by question code. */
    answers: jsonb("answers").$type<Record<string, string | { answer: string; rows: readonly string[] }>>().notNull().default({}),
    preparedByPrincipalId: uuid("prepared_by_principal_id")
      .notNull()
      .references(() => principals.id),
    /** The rows run with this member's rights, checked again on every row. */
    confirmedByPrincipalId: uuid("confirmed_by_principal_id").references(() => principals.id),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    /** The numbers the person agreed to, compared with the records after the run, and the rows they still have to come back for. */
    confirmedCounts: jsonb("confirmed_counts").$type<{ records: number; totals: Record<string, number>; left?: number }>(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("imports_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("imports_ws_kind_file_uq")
      .on(t.workspaceId, t.kind, t.sha256)
      .where(sql`${t.status} <> 'DISCARDED'`),
    index("imports_ws_created_idx").on(t.workspaceId, t.createdAt),
  ],
);

export const importSheets = pgTable(
  "import_sheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    importId: uuid("import_id")
      .notNull()
      .references(() => imports.id),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    hidden: boolean("hidden").notNull(),
    included: boolean("included").notNull(),
    headerLine: integer("header_line"),
    columns: jsonb("columns").$type<SheetColumn[]>().notNull(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("import_sheets_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("import_sheets_position_uq").on(t.importId, t.position),
  ],
);

/** One line of the file, titles and totals included. `cells` is what the file said and is never changed. */
export const importRows = pgTable(
  "import_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    importId: uuid("import_id")
      .notNull()
      .references(() => imports.id),
    sheetPosition: integer("sheet_position").notNull(),
    line: integer("line").notNull(),
    hidden: boolean("hidden").notNull(),
    cells: jsonb("cells").$type<(Cell | null)[]>().notNull(),
    /** What the person typed instead, by field. Null empties the cell. */
    corrections: jsonb("corrections").$type<Record<string, string | null>>().notNull().default({}),
    decision: text("decision", { enum: ["IMPORT", "SKIP"] }),
    /** The id of the record this row makes, kept across attempts so a retry sends the same payload. */
    recordId: uuid("record_id"),
    /** The commands agreed to at the last confirmation. NULL when the row was not part of it. */
    plan: jsonb("plan").$type<PlannedCommand[]>(),
    createdByCommandId: uuid("created_by_command_id")
      .notNull()
      .references(() => commands.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    rowVersion: integer("row_version").notNull().default(1),
  },
  (t) => [
    uniqueIndex("import_rows_ws_id_uq").on(t.workspaceId, t.id),
    uniqueIndex("import_rows_line_uq").on(t.importId, t.sheetPosition, t.line),
  ],
);
