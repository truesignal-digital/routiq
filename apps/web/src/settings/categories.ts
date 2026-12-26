import {
  APP_BOOKED_CATEGORY_CODES,
  CATEGORY_KINDS,
  inventoryItemNameKey as nameKey,
  type CategoryKind,
  type CompanyCategory,
  type ModuleCode,
  type Role,
} from "@routiq/contracts";

/** ADR-0013: the lists every branch shares are Direction's to change; Administrators read them. */
export function canChangeCategories(role: Role | undefined): boolean {
  return role === "DIRECTOR";
}

const MODULE_OF_KIND: Partial<Record<CategoryKind, ModuleCode>> = {
  ASSET_CLASS: "ASSETS",
  FUEL_TYPE: "ASSETS",
  ACTIVITY_TYPE: "ACTIVITIES",
  REVENUE_CATEGORY: "FINANCE",
  EXPENSE_CATEGORY: "FINANCE",
  DOCUMENT_TYPE: "DOCUMENTS",
  ISSUE_TYPE: "MAINTENANCE",
  PART_CATEGORY: "INVENTORY",
};

/** The lists the company uses: one a module that is off would read stays out of the way. */
export function categoryKindsFor(enabledModules: readonly ModuleCode[]): CategoryKind[] {
  return CATEGORY_KINDS.filter((kind) => {
    const module = MODULE_OF_KIND[kind];
    return module === undefined || enabledModules.includes(module);
  });
}

/** Revenue and expense categories say where an amount lands in a vehicle's result. */
export function takesLayer(kind: CategoryKind | undefined): boolean {
  return kind === "REVENUE_CATEGORY" || kind === "EXPENSE_CATEGORY";
}

export function canRetire(category: Pick<CompanyCategory, "kind" | "code">): boolean {
  return !(APP_BOOKED_CATEGORY_CODES[category.kind] ?? []).includes(category.code);
}

export function nameTaken(
  categories: readonly CompanyCategory[],
  kind: CategoryKind | undefined,
  names: readonly (string | undefined)[],
  exceptId?: string,
): boolean {
  const keys = names.map((name) => nameKey(name ?? "")).filter((key) => key !== "");
  return categories.some(
    (category) =>
      category.kind === kind &&
      category.id !== exceptId &&
      [category.labelFr, category.labelEn].some((name) => keys.includes(nameKey(name))),
  );
}

const CODE_MAX = 40;

/** The stable code records keep, from the French name: nobody has to invent one. */
export function categoryCode(labelFr: string, taken: ReadonlySet<string>): string {
  const words = nameKey(labelFr)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const base = /^[A-Z]/.test(words) ? words : `C_${words}`.replace(/_$/, "");
  let code = base.slice(0, CODE_MAX);
  for (let next = 2; taken.has(code); next += 1) {
    const suffix = `_${next}`;
    code = `${base.slice(0, CODE_MAX - suffix.length)}${suffix}`;
  }
  return code;
}
