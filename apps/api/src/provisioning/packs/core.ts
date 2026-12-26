import { COMPANY_SETTINGS_ROLES, LEDGER_READER_ROLES, ROLES, type Role } from "@routiq/contracts";
import type { approvalRules, categories } from "../../db/schema.js";

type ApprovalRuleDefault = Omit<typeof approvalRules.$inferInsert, "workspaceId">;

/** The amount up to which a maker role's money record, or a work order, needs nobody's approval. */
const RECORDING_BAND = 100_000n;

/** The amount up to which Finance decides a pending entry; above it, Direction (owner, 2026-10-05). */
const ENTRY_DECISION_BAND = 1_000_000n;

/** Rules with no filter: each role runs the command at any amount, in any branch. */
function wildcard(commandTypes: readonly string[], roles: readonly Role[]): ApprovalRuleDefault[] {
  return commandTypes.flatMap((commandType) =>
    roles.map((requiredRole) => ({
      commandType,
      categoryCode: null,
      branchId: null,
      amountMinMinor: null,
      amountMaxMinor: null,
      requiredRole,
      createdByCommandId: null,
    })),
  );
}

/** Rules bounded at `amountMaxMinor`: above it, the role's record waits for review. */
function banded(
  commandTypes: readonly string[],
  roles: readonly Role[],
  amountMaxMinor: bigint,
): ApprovalRuleDefault[] {
  return wildcard(commandTypes, roles).map((rule) => ({ ...rule, amountMaxMinor }));
}

/**
 * Rules no amount can satisfy (at least 1 and at most 0): each role may submit
 * and every submission waits for a second person (ADR-0017). A company that
 * wants small orders to pass is given a real band instead.
 */
function alwaysReviewed(commandTypes: readonly string[], roles: readonly Role[]): ApprovalRuleDefault[] {
  return wildcard(commandTypes, roles).map((rule) => ({ ...rule, amountMinMinor: 1n, amountMaxMinor: 0n }));
}

/**
 * Catalog approval defaults (§5.1). A role in a command's `allowedRoles` with
 * no matching rule is answered APPROVAL_REQUIRED, so every allowed role has a
 * row here and no other role does (`role-matrix.test.ts`).
 *
 * These are the pre-ADR-0009 defaults put through the role map (migration
 * 0036 does the same to existing workspaces), plus: DIRECTOR on every rule
 * shape, since Direction may approve anything; CASHIER on the money it records,
 * inside the same band as a driver; FINANCE on documents. The decisions follow
 * the ADR-0009 chain (migration 0037): work orders go to the branch's
 * Administrateur, entries to Finance up to 1 000 000 XAF, and anything above
 * it to Direction. The chain covers Finance's and the Administrateur's own
 * entries too (#412, migration 0038): only Direction's post at any amount.
 */
function defaultApprovalRules(): ApprovalRuleDefault[] {
  const DIRECTOR_ADMIN = ["DIRECTOR", "ADMIN"] as const;
  return [
    ...wildcard(
      [
        "register-asset",
        "commission-asset",
        "update-asset-details",
        "release-asset-to-service",
        "register-person",
        "update-person",
        "reopen-activity",
        "assign-asset",
      ],
      DIRECTOR_ADMIN,
    ),
    // A transfer between branches is the decision of finance or Direction:
    // the more specific rule outranks the wildcard ones above.
    {
      ...wildcard(["assign-asset"], ["FINANCE"])[0]!,
      categoryCode: "CROSS_BRANCH",
    },
    {
      ...wildcard(["assign-asset"], ["DIRECTOR"])[0]!,
      categoryCode: "CROSS_BRANCH",
    },

    // Settings belong to Direction (ADR-0009), except the company settings,
    // which the Administrators change too (ADR-0013, #711). Modules and
    // presets are platform-scope commands a vendor operator runs (ADR-0005),
    // so no tenant role has a rule for them.
    ...wildcard(
      [
        "update-approval-threshold",
        "set-summary-schedule",
        "start-import",
        "set-import-columns",
        "answer-import-questions",
        "correct-import-rows",
        "confirm-import",
        "discard-import",
        "update-company-details",
        "set-company-logo",
        "remove-company-logo",
        "set-company-theme",
      ],
      COMPANY_SETTINGS_ROLES,
    ),
    ...wildcard(
      [
        "create-category",
        "relabel-category",
        "deactivate-category",
        "reactivate-category",
        "create-branch",
        "rename-branch",
        "set-branch-status",
      ],
      ["DIRECTOR"],
    ),

    ...wildcard(["add-or-renew-document"], ["DIRECTOR", "ADMIN", "FINANCE"]),
    ...wildcard(["record-warranty", "end-warranty"], ["DIRECTOR", "ADMIN", "FINANCE"]),

    // Suppliers (ADR-0016, migration 0053): every role that records expenses
    // creates one, so the picker can add one without leaving the form; the
    // list is kept by Direction, the Administrators and Finance.
    ...wildcard(["register-supplier"], ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"]),
    ...wildcard(["update-supplier"], ["DIRECTOR", "ADMIN", "FINANCE"]),

    // App access. The handlers narrow ADMIN to the field roles in its branches.
    ...wildcard(
      [
        "add-member",
        "update-member-role",
        "deactivate-member",
        "reactivate-member",
        "reset-member-pin",
        "link-person-login",
        "unlink-person-login",
      ],
      DIRECTOR_ADMIN,
    ),
    // Every member changes their own PIN; the handler reads whose from the session.
    ...wildcard(["change-my-pin"], ROLES),
    // The Dashboard's readers keep their own dashboards (#770); the handler reads whose from the session.
    ...wildcard(["save-my-dashboard", "remove-my-dashboard", "arrange-my-dashboard"], LEDGER_READER_ROLES),

    // Money in: every role that records posts inside the band; above it the
    // entry waits for the chain below. Direction alone posts at any amount,
    // since no one is above it (#412; migration 0038).
    ...banded(["record-expense"], ["DRIVER", "ADMIN", "FINANCE", "DIRECTOR", "TECHNICIAN", "CASHIER"], RECORDING_BAND),
    ...banded(["record-revenue"], ["ADMIN", "FINANCE", "DIRECTOR", "CASHIER"], RECORDING_BAND),
    ...wildcard(["record-expense", "record-revenue"], ["DIRECTOR"]),

    // Finance decides an entry up to its own band, Direction at any amount.
    // DIRECTOR holds the band too: wherever the band matches it is the more
    // specific rule, and only the roles on it decide. Direction or an
    // Administrator moves it with update-approval-threshold ("approve-entry"
    // moves both decisions).
    ...banded(["approve-entry", "reject-entry"], ["FINANCE", "DIRECTOR"], ENTRY_DECISION_BAND),
    ...wildcard(["approve-entry", "reject-entry"], ["DIRECTOR"]),
    // Paying what is owed (ADR-0019, migration 0075). The cash desk gives and
    // takes back cash; undoing a payment is Finance's and Direction's.
    ...wildcard(["record-payment"], ["DIRECTOR", "FINANCE", "CASHIER"]),
    ...wildcard(["reverse-payment"], ["DIRECTOR", "FINANCE"]),
    ...wildcard(["reverse-entry", "lock-period"], ["FINANCE", "DIRECTOR"]),
    ...wildcard(["reopen-period"], ["DIRECTOR"]),

    ...wildcard(
      [
        "create-activity",
        "record-movement-leg",
        "record-meter-reading",
        "substitute-asset",
        "close-activity",
        "record-journey-sheet",
        "record-haulage-job-sheet",
      ],
      ["DIRECTOR", "ADMIN", "DRIVER"],
    ),
    // The workshop reads the odometer when a truck comes in.
    ...wildcard(["record-meter-reading"], ["TECHNICIAN"]),

    // Planned trips (ADR-0012 §3, migration 0045): the office books, assigns,
    // moves, edits and cancels with no approval; a driver may also start
    // their own trip.
    ...wildcard(
      ["plan-trip", "assign-trip", "reschedule-trip", "update-planned-trip", "cancel-planned-trip"],
      DIRECTOR_ADMIN,
    ),
    ...wildcard(["start-planned-trip"], ["DIRECTOR", "ADMIN", "DRIVER"]),

    ...wildcard(["report-issue"], ["DIRECTOR", "ADMIN", "TECHNICIAN", "DRIVER"]),
    // The workshop's own repair is not the workshop's to send back; the
    // handler keeps a driver to the vehicles they drive (#885).
    ...wildcard(["report-repair-not-fixed"], ["DIRECTOR", "ADMIN", "DRIVER"]),
    // Whoever reports may mark a problem safety-critical later; the handler
    // keeps taking the mark off to DIRECTOR and ADMIN (#96).
    ...wildcard(["change-issue-severity"], ["DIRECTOR", "ADMIN", "TECHNICIAN", "DRIVER"]),
    ...wildcard(
      ["resolve-issue", "dismiss-issue", "take-issue", "complete-work-order", "cancel-work-order"],
      ["DIRECTOR", "ADMIN", "TECHNICIAN"],
    ),
    // An order waits above the same limit as an expense (migration 0066).
    // DIRECTOR holds the band too: wherever it matches it is the more specific
    // rule, and only the roles on it pass. Finishing the job has no limit: each
    // of its costs meets record-expense's own.
    ...banded(["create-work-order"], ["DIRECTOR", "ADMIN", "TECHNICIAN"], RECORDING_BAND),
    ...wildcard(["create-work-order"], ["DIRECTOR"]),
    // Work orders are approved by the branch's Administrateur (ADR-0009), at
    // any amount, never by whoever wrote them.
    ...wildcard(
      ["approve-work-order", "reject-work-order", "approve-work-order-closure", "reject-work-order-completion"],
      DIRECTOR_ADMIN,
    ),

    // Stock (docs/specs/stock.md, migration 0054): the workshop creates a part
    // from the forms that pick one; Direction and the Administrateur edit it.
    ...wildcard(["create-inventory-item"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    ...wildcard(["update-inventory-item"], DIRECTOR_ADMIN),
    // Receiving parts is a fact the workshop records (migration 0055); the
    // invoice it writes follows record-expense's band, evaluated in the
    // handler. Taking a receipt back is Direction's and the Administrateur's.
    ...wildcard(["receive-stock"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    ...wildcard(["reverse-stock-receipt"], DIRECTOR_ADMIN),
    // Parts already on the shelf at go-live enter by an opening receipt with
    // a price and no entry in Money (migration 0059): Direction's and the
    // Administrateur's, with no band.
    ...wildcard(["record-opening-stock"], DIRECTOR_ADMIN),
    // Parts leave the store to a work order or a vehicle, and come back
    // (migration 0056): facts the workshop records, with no band.
    ...wildcard(["issue-stock", "return-stock"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    // A count is a fact the Administrateur and the Technicien record; when it
    // differs it always waits for a decision (migration 0057). The
    // Administrateur decides, and Direction too, which the handler narrows to
    // an Administrateur's own count (docs/specs/stock.md, Proposed 3).
    ...wildcard(["count-stock"], ["ADMIN", "TECHNICIAN"]),
    ...wildcard(["approve-stock-count", "reject-stock-count"], DIRECTOR_ADMIN),
    // A purchase order always waits (migration 0063). A second person decides
    // it; a Director alone may approve their own by a command that says so.
    ...alwaysReviewed(["submit-purchase-order"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    ...wildcard(["approve-purchase-order", "reject-purchase-order"], DIRECTOR_ADMIN),
    ...wildcard(["self-approve-purchase-order"], ["DIRECTOR"]),
    // Goods that arrived are a fact, with no band (migration 0064).
    ...wildcard(["cancel-purchase-order", "receive-purchase-order"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    // A transfer always waits for a manager of the source branch (migration
    // 0065); what left and what arrived are facts, with no band.
    ...alwaysReviewed(["submit-transfer-order"], ["DIRECTOR", "ADMIN", "TECHNICIAN"]),
    ...wildcard(["approve-transfer-order", "reject-transfer-order", "settle-transfer-discrepancy"], DIRECTOR_ADMIN),
    ...wildcard(
      ["cancel-transfer-order", "dispatch-transfer", "confirm-transfer-arrival"],
      ["DIRECTOR", "ADMIN", "TECHNICIAN"],
    ),

    // A receipt, the author's edit of a pending entry, and a note change no
    // posted amount, so there is no band: whoever could record may do them.
    ...wildcard(
      ["attach-evidence", "update-pending-entry", "add-note"],
      ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
    ),

    // Reading a notice is no decision: every member acknowledges their own
    // (#422), and anyone who sees a vehicle may say they saw Direction's note
    // on it (#98).
    ...wildcard(
      ["acknowledge-approval-rules", "acknowledge-note"],
      ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"],
    ),
  ];
}

export const corePack: {
  code: "CORE";
  version: 1;
  categories: Array<Omit<typeof categories.$inferInsert, "workspaceId">>;
  approvalRules: Array<Omit<typeof approvalRules.$inferInsert, "workspaceId">>;
} = {
  code: "CORE",
  version: 1,
  categories: [
    {
      kind: "DOCUMENT_TYPE",
      code: "INSURANCE",
      active: true,
      labelFr: "Assurance",
      labelEn: "Insurance",
    },
    {
      kind: "DOCUMENT_TYPE",
      code: "PERMIT",
      active: true,
      labelFr: "Permis",
      labelEn: "Permit",
    },
    // The papers a Cameroonian truck carries (#661); the French names are the
    // ones people use in English too. Mirrored for existing workspaces by
    // migration 0049.
    {
      kind: "DOCUMENT_TYPE",
      code: "VISITE_TECHNIQUE",
      active: true,
      labelFr: "Visite technique",
      labelEn: "Visite technique",
    },
    {
      kind: "DOCUMENT_TYPE",
      code: "CARTE_GRISE",
      active: true,
      labelFr: "Carte grise",
      labelEn: "Carte grise",
    },
    // What suppliers are (#888); the company adds its own from the supplier
    // form. Mirrored for existing workspaces by migration 0071.
    {
      kind: "SUPPLIER_TYPE",
      code: "GARAGE",
      active: true,
      labelFr: "Garage",
      labelEn: "Garage",
    },
    {
      kind: "SUPPLIER_TYPE",
      code: "FUEL_STATION",
      active: true,
      labelFr: "Station-service",
      labelEn: "Fuel station",
    },
    {
      kind: "SUPPLIER_TYPE",
      code: "PARTS_SELLER",
      active: true,
      labelFr: "Vendeur de pièces",
      labelEn: "Parts seller",
    },
    {
      kind: "SUPPLIER_TYPE",
      code: "OTHER",
      active: true,
      labelFr: "Autre",
      labelEn: "Other",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "FUEL",
      active: true,
      labelFr: "Carburant",
      labelEn: "Fuel",
      profitabilityLayer: "DIRECT",
      evidencePolicy: "RECEIPT_EXPECTED",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "REPAIRS",
      active: true,
      labelFr: "Réparations",
      labelEn: "Repairs",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "RECEIPT_EXPECTED",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "INSURANCE",
      active: true,
      labelFr: "Assurance",
      labelEn: "Insurance",
      profitabilityLayer: "OWNERSHIP",
      evidencePolicy: "RECEIPT_EXPECTED",
    },
    // The invoice of every stock receipt (docs/specs/stock.md, #757). Every
    // workspace has it, so it is there whenever the vendor turns Stock on.
    // Mirrored for existing workspaces by migration 0055.
    {
      kind: "EXPENSE_CATEGORY",
      code: "STOCK_PURCHASE",
      active: true,
      labelFr: "Achats pour le magasin",
      labelEn: "Store purchases",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "RECEIPT_EXPECTED",
    },
    // Where an issued part's cost lands on the vehicle (docs/specs/stock.md,
    // #758). Mirrored for existing workspaces by migration 0056.
    {
      kind: "EXPENSE_CATEGORY",
      code: "PARTS",
      active: true,
      labelFr: "Pièces",
      labelEn: "Parts",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "RECEIPT_EXPECTED",
    },
    // Where an approved count's difference lands (docs/specs/stock.md, #759):
    // shrinkage is a company cost, found stock reduces it. No receipt: the
    // count is the evidence. Mirrored for existing workspaces by migration 0057.
    {
      kind: "EXPENSE_CATEGORY",
      code: "STOCK_ADJUSTMENT",
      active: true,
      labelFr: "Écarts d'inventaire",
      labelEn: "Stock count differences",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    // What suppliers delivered on an order and have not invoiced yet
    // (docs/specs/stock-management.md): the other side of the store's value
    // until the invoice. Mirrored for existing workspaces by migration 0064.
    {
      kind: "EXPENSE_CATEGORY",
      code: "STOCK_RECEIVED_NOT_INVOICED",
      active: true,
      labelFr: "Reçu, non facturé",
      labelEn: "Received, not invoiced",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    // Store value that went from one branch to another: it sums to 0 over the
    // company. Mirrored for existing workspaces by migration 0065.
    {
      kind: "EXPENSE_CATEGORY",
      code: "STOCK_TRANSFER",
      active: true,
      labelFr: "Transferts de stock entre agences",
      labelEn: "Stock transfers between branches",
      profitabilityLayer: "MAINTENANCE",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "PARKING",
      active: true,
      labelFr: "Stationnement",
      labelEn: "Parking",
      profitabilityLayer: "DIRECT",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "DRIVER_ALLOWANCE",
      active: true,
      labelFr: "Indemnité chauffeur",
      labelEn: "Driver allowance",
      profitabilityLayer: "DIRECT",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    {
      kind: "EXPENSE_CATEGORY",
      code: "TOLLS",
      active: true,
      labelFr: "Péages",
      labelEn: "Tolls",
      profitabilityLayer: "DIRECT",
      evidencePolicy: "NO_RECEIPT_EXPECTED",
    },
    // Fault types a reporter picks from (#28). `defaultSafetyCritical` only
    // pre-checks the box; the reporter's confirmed flag is what grounds a
    // truck. Mirrored for existing workspaces by migration 0027.
    ...(
      [
        ["BRAKES", "Freins", "Brakes", true],
        ["STEERING", "Direction", "Steering", true],
        ["TYRES", "Pneumatiques", "Tyres", true],
        ["LIGHTING", "Éclairage", "Lighting", false],
        ["ENGINE", "Moteur", "Engine", false],
        ["BODYWORK", "Carrosserie", "Bodywork", false],
        ["OTHER", "Autre", "Other", false],
      ] as const
    ).map(([code, labelFr, labelEn, defaultSafetyCritical]) => ({
      kind: "ISSUE_TYPE" as const,
      code,
      active: true,
      labelFr,
      labelEn,
      defaultSafetyCritical,
    })),
    // What a vehicle runs on (#766). Mirrored for existing workspaces by migration 0067.
    ...(
      [
        ["DIESEL", "Gasoil", "Diesel"],
        ["PETROL", "Essence", "Petrol"],
        ["OTHER", "Autre", "Other"],
      ] as const
    ).map(([code, labelFr, labelEn]) => ({
      kind: "FUEL_TYPE" as const,
      code,
      active: true,
      labelFr,
      labelEn,
    })),
  ],
  approvalRules: defaultApprovalRules(),
};
