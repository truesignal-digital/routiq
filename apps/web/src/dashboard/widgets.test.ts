import { describe, expect, it } from "vitest";
import type { ModuleCode } from "@routiq/contracts";
import { dashboardTabSearch } from "./tabs.js";
import {
  chosenDashboard,
  DASHBOARD_PARAMS,
  DASHBOARD_WIDGETS,
  dashboardParam,
  dashboardsFor,
  READY_DASHBOARD_LAYOUTS,
  READY_DASHBOARDS,
  ROW_LAYOUTS,
} from "./widgets.js";

const ALL_MODULES: ModuleCode[] = ["CORE", "ASSETS", "FINANCE"];

describe("ready-made dashboard layouts", () => {
  it("gives every row as many widgets as its layout has columns", () => {
    for (const key of READY_DASHBOARDS) {
      for (const row of READY_DASHBOARD_LAYOUTS[key]) {
        expect(row.widgets.length, `${key}: ${row.layout}`).toBe(ROW_LAYOUTS[row.layout]);
      }
    }
  });

  it("places a widget at most once on a dashboard", () => {
    for (const key of READY_DASHBOARDS) {
      const widgets = READY_DASHBOARD_LAYOUTS[key].flatMap((row) => row.widgets.map((placement) => placement.widget));
      expect(new Set(widgets).size).toBe(widgets.length);
    }
  });

  it("keeps Company as the Overview it replaced: every widget, in the old rows and columns", () => {
    expect(
      READY_DASHBOARD_LAYOUTS.company.map((row) => [row.layout, ...row.widgets.map((placement) => placement.widget)]),
    ).toEqual([
      ["full", "summary"],
      ["lead", "why", "todo"],
      ["full", "vehicles"],
      ["thirds", "months", "branches", "comingUp"],
    ]);
    expect(new Set(READY_DASHBOARD_LAYOUTS.company.flatMap((row) => row.widgets.map((p) => p.widget)))).toEqual(
      new Set(DASHBOARD_WIDGETS),
    );
  });

  it("puts To do first on a phone in Company, as before", () => {
    const todo = READY_DASHBOARD_LAYOUTS.company.flatMap((row) => row.widgets).find((placement) => placement.widget === "todo");
    expect(todo?.phoneFirst).toBe(true);
  });
});

describe("dashboardsFor (who gets which)", () => {
  it("offers Direction and Finance all three, Company first", () => {
    for (const role of ["DIRECTOR", "FINANCE", "ADMIN"] as const) {
      expect(dashboardsFor(role, ALL_MODULES).map((layout) => layout.key)).toEqual(["company", "money", "fleet"]);
    }
  });

  it("offers none to the roles that keep Home's tiles", () => {
    for (const role of ["CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      expect(dashboardsFor(role, ALL_MODULES)).toEqual([]);
    }
  });

  it("offers none with the Money module off, or while membership loads", () => {
    expect(dashboardsFor("DIRECTOR", ["CORE", "ASSETS"])).toEqual([]);
    expect(dashboardsFor(undefined, undefined)).toEqual([]);
  });
});

describe("chosenDashboard", () => {
  const offered = dashboardsFor("DIRECTOR", ALL_MODULES);

  it("opens Company on the bare address and the named one otherwise", () => {
    expect(chosenDashboard(offered, undefined)?.key).toBe("company");
    expect(chosenDashboard(offered, "money")?.key).toBe("money");
    expect(chosenDashboard(offered, "fleet")?.key).toBe("fleet");
  });

  it("falls back to the first one offered when the address names one the viewer lacks", () => {
    const onlyFleet = offered.filter((layout) => layout.key === "fleet");
    expect(chosenDashboard(onlyFleet, "money")?.key).toBe("fleet");
    expect(chosenDashboard([], "money")).toBeUndefined();
  });
});

describe("the dashboard in the address", () => {
  it("spells every dashboard but Company, and the spelling round-trips", () => {
    for (const key of READY_DASHBOARDS) {
      const param = dashboardParam(key);
      if (key === "company") expect(param).toBeUndefined();
      else expect(DASHBOARD_PARAMS).toContain(param);
    }
  });

  it("rides beside the range when moving between the Dashboard's tabs", () => {
    expect(dashboardTabSearch(undefined)).toEqual({});
    expect(dashboardTabSearch("3-months", "money")).toEqual({ range: "3-months", dashboard: "money" });
    expect(dashboardTabSearch(undefined, "fleet")).toEqual({ dashboard: "fleet" });
  });
});
