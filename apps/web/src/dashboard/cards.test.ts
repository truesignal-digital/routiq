import { describe, expect, it } from "vitest";
import type { ModuleCode, Role } from "@routiq/contracts";
import { canOpenEntriesList, showsDashboardOverview, showsFleetCard, showsOwnProblems } from "./cards.js";

const ALL_MODULES: ModuleCode[] = ["CORE", "ASSETS", "FINANCE"];

describe("showsFleetCard", () => {
  it("follows the Trucks module, and waits for a known membership", () => {
    expect(showsFleetCard(ALL_MODULES)).toBe(true);
    expect(showsFleetCard(["CORE", "FINANCE"])).toBe(false);
    expect(showsFleetCard(undefined)).toBe(false);
  });
});

describe("showsOwnProblems", () => {
  it("is the driver's, where Maintenance is on", () => {
    const on: ModuleCode[] = [...ALL_MODULES, "MAINTENANCE"];
    expect(showsOwnProblems("DRIVER", on)).toBe(true);
    expect(showsOwnProblems("DRIVER", ALL_MODULES)).toBe(false);
    expect(showsOwnProblems("TECHNICIAN", on)).toBe(false);
    expect(showsOwnProblems(undefined, undefined)).toBe(false);
  });
});

describe("canOpenEntriesList", () => {
  it("matches the gate the entries screen itself applies", () => {
    const admitted: Role[] = ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "DRIVER"];
    for (const role of admitted) {
      expect(canOpenEntriesList(role, ALL_MODULES)).toBe(true);
    }
    expect(canOpenEntriesList("TECHNICIAN", ALL_MODULES)).toBe(false);
    expect(canOpenEntriesList("ADMIN", ["CORE", "ASSETS"])).toBe(false);
    expect(canOpenEntriesList(undefined, undefined)).toBe(false);
  });
});

describe("showsDashboardOverview (#666, dashboards.html \"Who sees what\")", () => {
  it("opens Direction, finance and administrators on the Dashboard's Overview", () => {
    for (const role of ["DIRECTOR", "FINANCE", "ADMIN"] as const) {
      expect(showsDashboardOverview(role, ALL_MODULES), role).toBe(true);
    }
  });

  it("keeps the cashier, the workshop and the driver on Home's tiles", () => {
    for (const role of ["CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      expect(showsDashboardOverview(role, ALL_MODULES), role).toBe(false);
    }
  });

  it("needs Money, and a known membership", () => {
    expect(showsDashboardOverview("DIRECTOR", ["CORE", "ASSETS"])).toBe(false);
    expect(showsDashboardOverview("DIRECTOR", undefined)).toBe(false);
  });
});
