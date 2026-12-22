import { describe, expect, it } from "vitest";
import { MAIN_REASONS, resultStory, stockMoveRows } from "./result-story.js";
import { categoryChange, internalFleetOverview, revenueChange, testOverview } from "./test-overview.js";

const counted = (postedEntries: number, comparisonPostedEntries: number) => ({
  postedEntries,
  comparisonPostedEntries,
  closedTrips: null,
});

describe("resultStory", () => {
  it("names the three biggest changes, each with what it did to the profit, and counts the smaller ones", () => {
    const story = resultStory(testOverview(), "profit");
    expect(story).toMatchObject({ posted: "both", periodMinor: 1_870_000, comparisonMinor: 1_970_000, month: "2026-10" });
    expect(story.reasons.map((reason) => [reason.key, reason.effectMinor])).toEqual([
      ["REVENUE", 660_000],
      ["FUEL", -420_000],
      ["REPAIRS", -360_000],
    ]);
    expect(story.smaller).toHaveLength(3);
  });

  it("adds up: every change together is the difference between the two results", () => {
    const overview = testOverview();
    const story = resultStory(overview, "profit");
    const effects = overview.changes.reduce((sum, row) => sum + (row.kind === "REVENUE" ? row.changeMinor : -row.changeMinor), 0);
    expect(effects).toBe(story.periodMinor - story.comparisonMinor);
  });

  it("adds up to the result itself when there is nothing to compare with", () => {
    const story = resultStory(testOverview({ counted: counted(3, 0) }), "profit");
    const amounts = [...story.reasons, ...story.smaller].reduce((sum, reason) => sum + reason.effectMinor, 0);
    expect(amounts).toBe(story.periodMinor);
  });

  it("reads expenses, and only expense changes, for a fleet with no revenue", () => {
    const story = resultStory(internalFleetOverview(), "costs");
    expect(story.periodMinor).toBe(7_690_000);
    expect(story.reasons.map((reason) => [reason.key, reason.effectMinor])).toEqual([
      ["FUEL", 420_000],
      ["REPAIRS", 360_000],
      ["OTHER", -100_000],
    ]);
  });

  it("never compares with a window that has nothing posted: the reasons become what the result is made of", () => {
    const story = resultStory(
      testOverview({
        counted: counted(3, 0),
        changes: [revenueChange(500_000, 0), categoryChange("FUEL", "Fuel", "Carburant", 200_000, 0)],
      }),
      "profit",
    );
    expect(story.posted).toBe("period");
    expect(story.reasons.map((reason) => reason.effectMinor)).toEqual([500_000, -200_000]);
  });

  it.each([
    ["comparison", 0, 4],
    ["neither", 0, 0],
  ] as const)("gives no reason when the period has nothing posted (%s)", (posted, now, before) => {
    const story = resultStory(testOverview({ counted: counted(now, before) }), "profit");
    expect(story).toMatchObject({ posted, reasons: [], smaller: [] });
  });

  it("opens no single month over several", () => {
    const base = testOverview();
    const story = resultStory({ ...base, period: { ...base.period, from: "2026-07-01", to: "2026-09-30" } }, "profit");
    expect(story.month).toBeUndefined();
    expect(story.reasons).toHaveLength(MAIN_REASONS);
  });
});

describe("stockMoveRows", () => {
  const moves = {
    partsOnVehicles: { periodMinor: 150_000, comparisonMinor: 0 },
    countDifferences: { periodMinor: 0, comparisonMinor: 40_000 },
    receivedNotInvoiced: { periodMinor: -1_100_000, comparisonMinor: 0 },
  };

  it("lists the moves of this period only", () => {
    expect(stockMoveRows(testOverview({ stockMoves: moves }))).toEqual([
      { key: "partsOnVehicles", minor: 150_000 },
      { key: "receivedNotInvoiced", minor: -1_100_000 },
    ]);
  });

  it("lists nothing when the read withholds them", () => {
    expect(stockMoveRows(testOverview({ stockMoves: null }))).toEqual([]);
  });

  it("keeps the store's moves out of the reasons", () => {
    const story = resultStory(testOverview({ stockMoves: moves }), "profit");
    const overview = testOverview();
    expect(story.reasons).toEqual(resultStory(overview, "profit").reasons);
  });
});
