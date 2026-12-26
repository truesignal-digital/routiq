import { inventoryItemNameKey, INVENTORY_UNITS, OPENING_STOCK_REASON, STOCK_QUANTITY_MAX, type InventoryUnit } from "@routiq/contracts";
import { and, asc, eq, isNotNull, or, sql } from "drizzle-orm";
import { stillInStore } from "../commands/opening-stock.js";
import { branches, categories, commands, importRows, inventoryItems, stockLocations, stockMovements } from "../db/schema.js";
import {
  registerImportKind,
  type FieldValues,
  type ImportChoice,
  type ImportField,
  type ImportKind,
  type ImportQuestion,
  type PlannedCommand,
  type RowIssue,
} from "./kind.js";
import { plain } from "./values.js";

export interface StockRefs {
  /** The branches this person may write to: one store each. */
  branches: readonly ImportChoice[];
  onlyBranch: string | undefined;
  categories: readonly ImportChoice[];
  items: readonly { id: string; name: string; unit: string; category: string | null; minimumQuantity: number | null }[];
  /** By `item id|branch code`, every store that already had something of the item, and the quantity it opened with, if it did. */
  held: ReadonlyMap<string, number | null>;
}

const UNIT_WORDS: Record<InventoryUnit, Omit<ImportChoice, "code">> = {
  PIECE: { labelFr: "Pièce", labelEn: "Piece", names: ["Pièces", "pc", "pcs", "pce", "pces", "u", "un", "unité", "unités", "unit", "units", "pieces"] },
  SET: { labelFr: "Jeu", labelEn: "Set", names: ["Jeux", "Kit", "Kits", "Sets"] },
  LITRE: { labelFr: "Litre", labelEn: "Litre", names: ["Litres", "l", "lt", "ltr", "liter", "liters"] },
  KG: { labelFr: "Kilogramme", labelEn: "Kilogram", names: ["kg", "kgs", "kilo", "kilos", "kilogrammes", "kilograms"] },
  METRE: { labelFr: "Mètre", labelEn: "Metre", names: ["Mètres", "m", "ml", "metres", "meter", "meters"] },
  PAIR: { labelFr: "Paire", labelEn: "Pair", names: ["Paires", "pairs"] },
};

const UNITS: readonly ImportChoice[] = INVENTORY_UNITS.map((code) => ({ code, ...UNIT_WORDS[code] }));

/** "3 pcs": the words of every unit, after the number. */
const UNIT_AFTER = new RegExp(
  String.raw`\s*(${UNITS.flatMap((unit) => [unit.labelFr, unit.labelEn, ...(unit.names ?? [])])
    .sort((left, right) => right.length - left.length)
    .join("|")})\.?\s*$`,
  "i",
);

function unitAfter(quantity: string | undefined): string | undefined {
  const words = plain(UNIT_AFTER.exec(quantity ?? "")?.[1] ?? "");
  return words === "" ? undefined : UNITS.find((unit) => [unit.labelFr, unit.labelEn, ...(unit.names ?? [])].some((name) => plain(name) === words))?.code;
}

function fields(refs: StockRefs): readonly ImportField[] {
  return [
    {
      code: "name",
      type: "text",
      required: true,
      maxLength: 120,
      names: ["Désignation", "Article", "Nom", "Nom de l'article", "Libellé", "Pièce", "Produit", "Item", "Item name", "Name", "Part", "Description"],
    },
    {
      code: "branch",
      type: "choice",
      required: true,
      choices: refs.branches,
      names: ["Agence", "Magasin", "Dépôt", "Site", "Branche", "Branch", "Store", "Warehouse", "Location"],
      guesses: ["Ville"],
    },
    {
      code: "quantity",
      type: "whole",
      required: true,
      min: 0,
      max: STOCK_QUANTITY_MAX,
      unit: UNIT_AFTER,
      names: ["Quantité", "Qté", "Qte", "Quantité en stock", "Stock", "En stock", "Stock actuel", "Quantity", "Qty", "In stock", "On hand"],
    },
    {
      code: "unit",
      type: "choice",
      required: true,
      choices: UNITS,
      names: ["Unité", "Unité de mesure", "U.", "UM", "Unit", "Unit of measure"],
    },
    {
      code: "unitPrice",
      type: "amount",
      each: true,
      min: 1,
      names: ["P.U.", "PU", "Prix unitaire", "Prix d'achat unitaire", "Coût unitaire", "Unit price", "Unit cost"],
      guesses: ["Prix", "Price", "Cost"],
    },
    {
      code: "value",
      type: "amount",
      derived: true,
      names: ["Valeur", "Valeur du stock", "Valeur totale", "Montant", "Total", "Value", "Stock value", "Amount"],
    },
    ...(refs.categories.length === 0
      ? []
      : [{
          code: "category",
          type: "choice" as const,
          choices: refs.categories,
          fillsDown: true as const,
          names: ["Famille", "Catégorie", "Rayon", "Family", "Category"],
        }]),
    { code: "minimumQuantity", type: "whole", min: 0, max: STOCK_QUANTITY_MAX, names: ["Stock minimum", "Stock mini", "Seuil", "Minimum", "Minimum stock", "Reorder level"] },
  ];
}

function itemKey(values: FieldValues): string | undefined {
  const name = values["name"];
  return name === undefined ? undefined : inventoryItemNameKey(String(name));
}

function itemNamed(refs: StockRefs, key: string | undefined) {
  return key === undefined ? undefined : refs.items.find((item) => inventoryItemNameKey(item.name) === key);
}

/** "Magasin Douala" names one branch. Two, or none, is no suggestion. */
function branchInName(sheet: string, choices: readonly ImportChoice[]): string | undefined {
  const words = ` ${plain(sheet)} `;
  const found = choices.filter((branch) => [branch.labelFr, branch.code].some((name) => words.includes(` ${plain(name)} `)));
  return found.length === 1 ? found[0]?.code : undefined;
}

/** The parts on the shelves on the day a company starts: each line opens its item, once, and puts its quantity in one store. */
export const stockKind: ImportKind<StockRefs> = {
  code: "STOCK",
  module: "INVENTORY",
  roles: ["DIRECTOR", "ADMIN"],
  groupBy: ["branch"],

  async load(tx, auth) {
    const branchRows = await tx
      .select({ id: branches.id, code: branches.code, name: branches.name })
      .from(branches)
      .where(and(eq(branches.workspaceId, auth.workspaceId), eq(branches.active, true)))
      .orderBy(asc(branches.name));
    const scope = auth.branchScope;
    const allowed = branchRows.filter((branch) => scope === "ALL" || scope.includes(branch.id));
    const categoryRows = await tx
      .select({ code: categories.code, labelFr: categories.labelFr, labelEn: categories.labelEn })
      .from(categories)
      .where(and(eq(categories.workspaceId, auth.workspaceId), eq(categories.kind, "PART_CATEGORY"), eq(categories.active, true)))
      .orderBy(asc(categories.code));
    const items = await tx
      .select({ id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit, category: categories.code, minimumQuantity: inventoryItems.minimumQuantity })
      .from(inventoryItems)
      .leftJoin(categories, and(eq(categories.workspaceId, inventoryItems.workspaceId), eq(categories.id, inventoryItems.categoryId)))
      .where(eq(inventoryItems.workspaceId, auth.workspaceId));
    const held = await tx
      .select({
        itemId: stockMovements.itemId,
        branch: branches.code,
        opened: sql<number | null>`(sum(${stockMovements.quantity}) filter (where ${stockMovements.reasonCode} = ${OPENING_STOCK_REASON}))::int`,
      })
      .from(stockMovements)
      .innerJoin(stockLocations, and(eq(stockLocations.workspaceId, stockMovements.workspaceId), eq(stockLocations.id, stockMovements.locationId)))
      .innerJoin(branches, and(eq(branches.workspaceId, stockLocations.workspaceId), eq(branches.id, stockLocations.branchId)))
      .where(stillInStore(auth.workspaceId))
      .groupBy(stockMovements.itemId, branches.code);
    return {
      branches: allowed.map((branch) => ({ code: branch.code, labelFr: branch.name, labelEn: branch.name })),
      onlyBranch: branchRows.length === 1 ? allowed[0]?.code : undefined,
      categories: categoryRows,
      items,
      held: new Map(held.map(({ itemId, branch, opened }) => [`${itemId}|${branch}`, opened])),
    };
  },

  fields,

  questions({ matched, rows, sheets, titleDates, refs }) {
    const questions: ImportQuestion[] = [];
    if (!matched.has("branch") && refs.onlyBranch === undefined) {
      for (const sheet of sheets) {
        const suggestion = branchInName(sheet.name, refs.branches);
        questions.push({
          code: `branch.${sheet.position}`,
          type: "choice",
          options: refs.branches,
          ...(suggestion === undefined ? {} : { suggestion }),
          rows: sheet.rows,
          heading: sheet.name,
        });
      }
    }
    if (!matched.has("unit")) {
      questions.push({ code: "unit", type: "choice", options: UNITS, rows: rows.length });
    }
    // One day for the whole count: two sheets that name different days suggest neither.
    const [suggestion, another] = titleDates;
    questions.push({
      code: "stock-date",
      type: "date",
      ...(suggestion === undefined || another !== undefined ? {} : { suggestion }),
      rows: rows.length,
    });
    return questions;
  },

  complete(input, { answers, matched, refs }, { sheet, original, corrected, unread }) {
    const values: Record<string, string | number> = { ...input };
    const issues: RowIssue[] = [];
    if (!matched.has("branch")) {
      const branch = refs.onlyBranch ?? answers[`branch.${sheet.position}`];
      if (branch !== undefined) values["branch"] ??= branch;
    }
    if (!matched.has("unit") && answers["unit"] !== undefined) values["unit"] ??= answers["unit"];
    const said = corrected.has("quantity") ? undefined : unitAfter(original["quantity"]);
    if (said !== undefined && !corrected.has("unit") && !unread.has("unit")) {
      values["unit"] ??= said;
      if (values["unit"] !== said) issues.push({ field: "unit", code: "DIFFERS_FROM_QUANTITY" });
    }
    const [quantity, price] = [values["quantity"], values["unitPrice"]];
    if (typeof quantity === "number" && quantity > 0 && price === undefined) issues.push({ field: "unitPrice", code: "REQUIRED" });
    if (typeof quantity === "number" && typeof price === "number") {
      const value = quantity * price;
      if (Number.isSafeInteger(value)) values["value"] = value;
      else issues.push({ field: "unitPrice", code: "OUT_OF_RANGE" });
    }
    return { values, issues };
  },

  // One item in two stores is two lines of stock, so nothing repeats before the store is known.
  keys(values) {
    const key = itemKey(values);
    return key === undefined || values["branch"] === undefined ? [] : [`${key}|${values["branch"]}`];
  },

  existing(values, refs) {
    const item = itemNamed(refs, itemKey(values));
    if (item === undefined) return undefined;
    const opened = refs.held.get(`${item.id}|${values["branch"]}`);
    const kept = (["category", "minimumQuantity"] as const).flatMap((field) =>
      values[field] === undefined || values[field] === item[field] ? [] : [{ field, ...(item[field] === null ? {} : { value: item[field] }) }],
    );
    if (values["quantity"] === 0 || opened !== undefined) {
      const quantity = values["quantity"];
      const count = typeof opened === "number" && quantity !== undefined && opened !== quantity ? [{ field: "quantity", value: opened }] : [];
      return { recordId: item.id, differs: [...count, ...kept] };
    }
    return values["unit"] !== undefined && values["unit"] !== item.unit ? { field: "unit", code: "DIFFERS_FROM_RECORD" } : { differs: kept };
  },

  shared(values) {
    const key = itemKey(values);
    return key === undefined ? undefined : { key, alike: ["unit", "category", "minimumQuantity"], only: values["quantity"] === 0 };
  },

  plan(values, recordId, { refs, answers }, sharedBy) {
    const known = itemNamed(refs, itemKey(values))?.id ?? sharedBy;
    const planned: PlannedCommand[] = [];
    if (known === undefined) {
      planned.push({
        name: "create-inventory-item",
        version: 1,
        payload: {
          id: recordId,
          name: values["name"],
          unit: values["unit"],
          ...(values["category"] === undefined ? {} : { categoryCode: values["category"] }),
          ...(values["minimumQuantity"] === undefined ? {} : { minimumQuantity: values["minimumQuantity"] }),
        },
      });
    }
    if (values["quantity"] !== 0) {
      planned.push({
        name: "record-opening-stock",
        version: 1,
        payload: {
          movementId: recordId,
          itemId: known ?? recordId,
          branchCode: values["branch"],
          quantity: values["quantity"],
          unitPriceMinor: values["unitPrice"],
          economicDate: answers["stock-date"],
        },
      });
    }
    return planned;
  },

  async saved(tx, workspaceId, importId) {
    const [row] = await tx
      .select({
        records: sql<number>`count(distinct ${importRows.id})::int`,
        value: sql<string>`coalesce(sum(${stockMovements.valueMinor}), 0)::text`,
      })
      .from(importRows)
      .innerJoin(commands, and(eq(commands.workspaceId, importRows.workspaceId), eq(commands.importRowId, importRows.id)))
      .leftJoin(inventoryItems, and(eq(inventoryItems.workspaceId, commands.workspaceId), eq(inventoryItems.createdByCommandId, commands.id)))
      .leftJoin(stockMovements, and(eq(stockMovements.workspaceId, commands.workspaceId), eq(stockMovements.createdByCommandId, commands.id)))
      .where(
        and(eq(importRows.workspaceId, workspaceId), eq(importRows.importId, importId), or(isNotNull(inventoryItems.id), isNotNull(stockMovements.id))),
      );
    return { records: row?.records ?? 0, totals: { value: Number(row?.value ?? 0) } };
  },
};

registerImportKind(stockKind);
