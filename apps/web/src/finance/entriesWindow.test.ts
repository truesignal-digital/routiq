import { describe, expect, it } from "vitest";
import { monthsWindow, searchWindow, shiftMonth, windowKey, windowOfKey } from "./entriesWindow.js";

describe("the days the entries list opens on", () => {
  it("covers whole months, leap February and the turn of the year included", () => {
    expect(monthsWindow("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(monthsWindow("2026-11", 12)).toEqual({ from: "2025-12-01", to: "2026-11-30" });
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  });

  it("reads a window as it is and a month as its days", () => {
    expect(searchWindow({ economicFrom: "2026-12-01", economicTo: "2026-12-24", economicMonth: "2026-10" })).toEqual({
      from: "2026-12-01",
      to: "2026-12-24",
    });
    expect(searchWindow({ economicMonth: "2026-10" })).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(searchWindow({ economicFrom: "2026-12-01" })).toBeUndefined();
  });

  it("survives the trip through a filter's value", () => {
    const window = { from: "2026-12-01", to: "2026-12-24" };
    expect(windowOfKey(windowKey(window))).toEqual(window);
    expect(windowOfKey("")).toBeUndefined();
  });
});
