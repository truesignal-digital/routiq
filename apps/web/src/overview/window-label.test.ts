import { describe, expect, it } from "vitest";
import { partialWindows, singleMonth, windowLabel } from "./window-label.js";

const december = { from: "2026-12-01", to: "2026-12-22" };
const november = { from: "2026-11-01", to: "2026-11-22" };

describe("windowLabel", () => {
  it("names the days of a month so far and the months of whole ones", () => {
    expect(windowLabel(december, "THIS_MONTH", "en")).toBe("1–22 December");
    expect(windowLabel({ from: "2026-11-01", to: "2026-11-30" }, "LAST_MONTH", "en")).toBe("November 2026");
    expect(windowLabel({ from: "2026-11-01", to: "2026-11-30" }, "LAST_MONTH", "fr")).toBe("novembre 2026");
  });
});

describe("partialWindows", () => {
  it("says both months are partial when both stop on the 22nd", () => {
    expect(partialWindows(december, november)).toBe("both");
  });

  it("says one is partial when the months have different lengths", () => {
    expect(partialWindows({ from: "2026-03-01", to: "2026-03-29" }, { from: "2026-02-01", to: "2026-02-28" })).toBe("period");
    expect(partialWindows({ from: "2026-11-01", to: "2026-11-30" }, { from: "2026-10-01", to: "2026-10-30" })).toBe("comparison");
  });

  it("knows whole months, a leap February included", () => {
    expect(partialWindows({ from: "2026-09-01", to: "2026-11-30" }, { from: "2026-06-01", to: "2026-08-31" })).toBe("none");
    expect(partialWindows({ from: "2028-02-01", to: "2028-02-29" }, { from: "2028-01-01", to: "2028-01-31" })).toBe("none");
    expect(partialWindows({ from: "2028-02-01", to: "2028-02-28" }, { from: "2028-01-01", to: "2028-01-28" })).toBe("both");
  });
});

describe("singleMonth", () => {
  it("names the month of a window inside one month only", () => {
    expect(singleMonth(december)).toBe("2026-12");
    expect(singleMonth({ from: "2026-09-01", to: "2026-11-30" })).toBeUndefined();
  });
});
