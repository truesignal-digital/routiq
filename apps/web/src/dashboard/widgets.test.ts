import { describe, expect, it } from "vitest";
import type { ModuleCode } from "@routiq/contracts";
import { DASHBOARD_WIDGETS, ROW_LAYOUTS, storedRows, widgetVisible } from "./widgets.js";

const ALL_MODULES: ModuleCode[] = ["CORE", "ASSETS", "FINANCE"];

describe("widgetVisible (who sees a block)", () => {
  it("shows every block to Direction, Finance and administrators", () => {
    for (const role of ["DIRECTOR", "FINANCE", "ADMIN"] as const) {
      expect(DASHBOARD_WIDGETS.filter((widget) => widgetVisible(widget, role, ALL_MODULES)), role).toEqual([
        ...DASHBOARD_WIDGETS,
      ]);
    }
  });

  it("shows none to the cashier, the workshop and the driver, nor with Money off or while membership loads", () => {
    for (const role of ["CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      expect(DASHBOARD_WIDGETS.some((widget) => widgetVisible(widget, role, ALL_MODULES)), role).toBe(false);
    }
    expect(widgetVisible("summary", "DIRECTOR", ["CORE", "ASSETS"])).toBe(false);
    expect(widgetVisible("summary", undefined, undefined)).toBe(false);
  });
});

describe("storedRows", () => {
  it("draws a saved dashboard's rows in their order, each as wide as its layout", () => {
    const rows = storedRows([
      { layout: "full", widgets: ["summary"] },
      { layout: "lead", widgets: ["why", "todo"] },
    ]);
    expect(rows.map((row) => row.widgets.map((placement) => placement.widget))).toEqual([["summary"], ["why", "todo"]]);
    for (const row of rows) expect(row.widgets).toHaveLength(ROW_LAYOUTS[row.layout]);
  });
});
