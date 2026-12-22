import { describe, expect, it } from "vitest";
import { STOCK_VALUE_ROLES, seesStockValue } from "./stock-movements.js";
import {
  stockLedgerQuery,
  stockLevelListQuery,
  stockLevelListResponse,
  stockSummaryQuery,
} from "./stock-overview.js";
import { stockOpenWorkQuery } from "./stock-open-work.js";

describe("stock overview contracts", () => {
  it("shows value to Direction, the Administrateur and Finance only (Proposed 2)", () => {
    expect(STOCK_VALUE_ROLES).toEqual(["DIRECTOR", "ADMIN", "FINANCE"]);
    expect(seesStockValue("TECHNICIAN")).toBe(false);
    expect(seesStockValue("CASHIER")).toBe(false);
    expect(seesStockValue("DRIVER")).toBe(false);
    expect(seesStockValue(undefined)).toBe(false);
  });

  it("filters the levels to parts below zero, and the movements by kind and part", () => {
    expect(stockLevelListQuery.parse({ only: "negative" })).toMatchObject({ only: "negative", limit: 50 });
    expect(stockLevelListQuery.safeParse({ only: "positive" }).success).toBe(false);
    expect(stockLedgerQuery.parse({ kind: "ISSUE" })).toMatchObject({ kind: "ISSUE" });
    expect(stockLedgerQuery.safeParse({ kind: "SOLD" }).success).toBe(false);
    expect(stockLedgerQuery.safeParse({ itemId: "not-a-uuid" }).success).toBe(false);
  });

  it("carries no value for a role that does not read it", () => {
    const withheld = stockLevelListResponse.parse({
      items: [
        {
          id: "0b7a6f8e-4b4c-4c0e-9d6e-1f2a3b4c5d6e",
          name: "Filtre à huile",
          unit: "PIECE",
          category: null,
          minimumQuantity: null,
          active: true,
          rowVersion: 1,
          quantity: 6,
          averageUnitCostMinor: null,
          valueMinor: null,
          negativeBalance: false,
          branches: [{ id: "31b8bec4-6d0f-4a30-a510-01ad8426bca1", name: "Douala", quantity: 6 }],
          inTransit: { outgoingUnits: 0, incomingUnits: 0 },
          minimumCheck: null,
        },
      ],
      nextCursor: null,
      valueShown: false,
      total: null,
      minimumsChecked: false,
    });
    expect(withheld.total).toBeNull();
  });

  it("narrows to one branch by its id, and to items under their minimum", () => {
    const branchId = "31b8bec4-6d0f-4a30-a510-01ad8426bca1";
    expect(stockSummaryQuery.parse({ branchId })).toEqual({ branchId });
    expect(stockLevelListQuery.parse({ branchId, only: "below_minimum" })).toMatchObject({ branchId, only: "below_minimum" });
    expect(stockLedgerQuery.parse({ branchId })).toMatchObject({ branchId });
    for (const query of [stockSummaryQuery, stockLevelListQuery, stockLedgerQuery, stockOpenWorkQuery]) {
      expect(query.safeParse({ branchId: "DLA" }).success).toBe(false);
    }
  });
});
