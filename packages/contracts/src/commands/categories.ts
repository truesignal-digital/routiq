export const CATEGORY_KINDS = [
  "ASSET_CLASS",
  "ACTIVITY_TYPE",
  "REVENUE_CATEGORY",
  "EXPENSE_CATEGORY",
  "DOCUMENT_TYPE",
  "ISSUE_TYPE",
  /** A group of parts in Stock (docs/specs/stock.md): Filtres, Freinage… */
  "PART_CATEGORY",
  /** What a supplier is (#888): Garage, Station-service, and the company's own. */
  "SUPPLIER_TYPE",
  /** What a vehicle runs on (#766): Diesel, Petrol… */
  "FUEL_TYPE",
] as const;

export const PROFITABILITY_LAYERS = [
  "DIRECT",
  "MAINTENANCE",
  "OWNERSHIP",
  "SHARED",
] as const;

export const EVIDENCE_POLICIES = [
  "RECEIPT_EXPECTED",
  "NO_RECEIPT_EXPECTED",
] as const;

export type CategoryKind = (typeof CATEGORY_KINDS)[number];
export type ProfitabilityLayer = (typeof PROFITABILITY_LAYERS)[number];
export type EvidencePolicy = (typeof EVIDENCE_POLICIES)[number];

/** Only Stock can book these expense categories. A pending edit keeps its original category. */
export const STOCK_ONLY_CATEGORY_CODES: readonly string[] = [
  "STOCK_PURCHASE",
  "STOCK_ADJUSTMENT",
  "STOCK_RECEIVED_NOT_INVOICED",
  "STOCK_TRANSFER",
];

/**
 * Categories the app books under by itself: fuel, a repair's cost, parts taken
 * from Stock, the supplier types its own forms add with. Settings renames them
 * but never offers to retire them, or the action that needs one would be refused.
 */
export const APP_BOOKED_CATEGORY_CODES: Readonly<Partial<Record<CategoryKind, readonly string[]>>> = {
  EXPENSE_CATEGORY: [...STOCK_ONLY_CATEGORY_CODES, "FUEL", "PARTS", "REPAIRS"],
  SUPPLIER_TYPE: ["GARAGE", "FUEL_STATION", "PARTS_SELLER", "OTHER"],
};
