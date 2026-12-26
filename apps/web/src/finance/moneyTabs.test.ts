import { describe, expect, it } from "vitest";
import type { Role } from "@routiq/contracts";
import { activeMoneyTab, visibleMoneyTabs } from "./moneyTabs.js";

const FINANCE = ["FINANCE"] as const;

describe("Money tabs (#664)", () => {
  it("reads the tab from the address, with the record panel over Entries", () => {
    expect(activeMoneyTab("/finance")).toBe("overview");
    expect(activeMoneyTab("/finance/")).toBe("overview");
    expect(activeMoneyTab("/finance/entries")).toBe("entries");
    expect(activeMoneyTab("/finance/record")).toBe("entries");
    expect(activeMoneyTab("/finance/approve")).toBe("approve");
    expect(activeMoneyTab("/finance/owed")).toBe("owed");
    expect(activeMoneyTab("/finance/suppliers")).toBe("suppliers");
    expect(activeMoneyTab("/finance/periods")).toBe("months");
    expect(activeMoneyTab("/finance/periods/2026-09")).toBe("months");
  });

  it.each<[Role, string[]]>([
    ["DIRECTOR", ["overview", "entries", "approve", "owed", "suppliers", "months"]],
    ["FINANCE", ["overview", "entries", "approve", "owed", "suppliers", "months"]],
    ["ADMIN", ["overview", "entries", "owed", "suppliers"]],
    ["CASHIER", ["overview", "entries", "owed", "suppliers"]],
    ["DRIVER", ["entries"]],
    ["TECHNICIAN", []],
  ])("shows %s only the tabs it can use", (role, tabs) => {
    expect(visibleMoneyTabs(role, FINANCE)).toEqual(tabs);
  });

  it("shows nothing with the Finance module off", () => {
    expect(visibleMoneyTabs("DIRECTOR", [])).toEqual([]);
  });
});
