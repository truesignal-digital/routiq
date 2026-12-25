// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FinanceOverviewResponse } from "@routiq/contracts";
import { i18n } from "../../i18n/index.js";
import type { DashboardMode } from "./money-view.js";
import { ResultStory } from "./ResultStory.js";
import { categoryChange, internalFleetOverview, testOverview } from "./test-overview.js";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, search, children, ...props }: { to: string; search?: Record<string, string | undefined>; children?: ReactNode }) => (
    <a
      href={`${to}?${new URLSearchParams(
        Object.entries(search ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ).toString()}`}
      {...props}
    >
      {children}
    </a>
  ),
}));

const windows = { period: "1–9 October", comparison: "1–9 September", periodShort: "1–9 Oct", comparisonShort: "1–9 Sept" };

function show(overview: FinanceOverviewResponse, mode: DashboardMode = "profit") {
  render(<ResultStory overview={overview} mode={mode} windows={windows} />);
}

const text = (slot: string) => document.querySelector(`[data-slot='${slot}']`)?.textContent?.replace(/\s/g, " ") ?? "";
const links = (slot: string) => [...document.querySelectorAll(`[data-slot='${slot}'] a`)].map((link) => link.getAttribute("href"));
const counted = (postedEntries: number, comparisonPostedEntries: number) => ({ postedEntries, comparisonPostedEntries, closedTrips: null });

const stockMoves = {
  partsOnVehicles: { periodMinor: 150_000, comparisonMinor: 0 },
  countDifferences: { periodMinor: 150_000, comparisonMinor: 0 },
  receivedNotInvoiced: { periodMinor: -1_100_000, comparisonMinor: 0 },
};

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterEach(cleanup);
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

describe("ResultStory", () => {
  it("says the result, how it compares, and why, before any chart", () => {
    show(testOverview());
    expect(text("result-sentence")).toBe("1–9 October: a profit of 1 870 000 FCFA.");
    expect(text("result-comparison")).toBe("That is 100 000 FCFA worse than 1–9 September, which had a profit of 1 970 000 FCFA.");
    const reasons = [...document.querySelectorAll("[data-slot='result-reason']")].map((row) => row.textContent?.replace(/\s/g, " "));
    expect(reasons).toHaveLength(3);
    expect(reasons[1]).toMatch(/Spending on Fuel rose by 420 000 FCFA/);
    expect(reasons[1]).toMatch(/3 000 000 FCFA/);
    expect(reasons[1]).toMatch(/2 580 000 FCFA/);
    expect((document.querySelector("[data-slot='result-calculation']") as HTMLDetailsElement).open).toBe(false);
  });

  it("opens the entries each reason adds up", () => {
    show(testOverview());
    expect(links("result-reasons")).toEqual([
      "/finance/entries?status=LEDGER&direction=REVENUE&economicMonth=2026-10",
      "/finance/entries?status=LEDGER&direction=EXPENSE&category=FUEL&economicMonth=2026-10",
      "/finance/entries?status=LEDGER&direction=EXPENSE&category=REPAIRS&economicMonth=2026-10",
    ]);
  });

  it("lists the store's moves apart from the reasons, each opening its movements", () => {
    show(testOverview({ stockMoves }));
    expect(document.querySelectorAll("[data-slot='result-reason']")).toHaveLength(3);
    expect(links("result-stock-moves")).toEqual([
      "/stock/movements?kind=ISSUE",
      "/stock/movements?kind=ADJUSTMENT",
      "/stock/movements?kind=RECEIPT",
    ]);
    const received = document.querySelector("[data-move='receivedNotInvoiced']")?.textContent?.replace(/\s/g, " ") ?? "";
    expect(received).toContain("1 100 000 FCFA");
    expect(received).not.toMatch(/[−-]1 100 000/);
  });

  it("calls count differences a balance, and says which records the link opens", () => {
    const only = (key: keyof typeof stockMoves, periodMinor: number) => {
      cleanup();
      const none = { periodMinor: 0, comparisonMinor: 0 };
      const moves = { partsOnVehicles: none, countDifferences: none, receivedNotInvoiced: none };
      show(testOverview({ stockMoves: { ...moves, [key]: { ...none, periodMinor } } }));
      return text("result-stock-moves");
    };
    const missing = only("countDifferences", 150_000);
    expect(missing).toContain("Parts missing, minus parts found");
    expect(missing).toContain("All adjustments. Transfer losses are on the transfer order.");
    expect(only("countDifferences", -40_000)).toContain("Parts found, minus parts missing");
    expect(only("partsOnVehicles", 150_000)).toContain("Parts put on vehicles, minus returns");
    expect(only("partsOnVehicles", -150_000)).toContain("Parts returned from vehicles");
    expect(links("result-stock-moves")).toEqual(["/stock/movements?kind=RETURN"]);
  });

  it("says nothing is posted instead of a profit of 0, and still says what the last period had", () => {
    show(testOverview({ counted: counted(0, 4), changes: [], stockMoves }));
    expect(text("result-sentence")).toBe("Nothing is posted for 1–9 October yet, so there is no profit or loss to show.");
    expect(text("result-comparison")).toBe("1–9 September had a profit of 1 970 000 FCFA.");
    expect(document.querySelector("[data-slot='result-reasons']")).toBeNull();
    expect(document.querySelector("[data-slot='result-calculation']")).toBeNull();
    // The store still moved: that is said, not hidden.
    expect(document.querySelectorAll("[data-slot='result-stock-move']")).toHaveLength(3);
  });

  it("says what waits for approval when nothing is posted, and leaves it out of a posted result", () => {
    show(testOverview({ counted: counted(0, 4), changes: [] }));
    expect(text("result-waiting")).toBe("Not counted: 6 entries in the period wait for approval (1 140 000 FCFA).");
    cleanup();
    show(testOverview());
    expect(document.querySelector("[data-slot='result-waiting']")).toBeNull();
  });

  it("says there is nothing to compare with, and what the result is made of", () => {
    show(testOverview({ counted: counted(4, 0) }));
    expect(text("result-comparison")).toBe("Nothing is posted for 1–9 September, so there is nothing to compare with.");
    expect(screen.getByRole("heading", { name: "What the result is made of" })).toBeTruthy();
    expect(document.querySelector("[data-slot='result-calculation']")).toBeNull();
    const smaller = document.querySelector("[data-slot='result-smaller']") as HTMLDetailsElement;
    expect(smaller.open).toBe(false);
    expect(smaller.querySelector("summary")?.textContent).toBe("Show 3 smaller amounts");
    expect([...smaller.querySelectorAll("[data-slot='result-reason']")].map((row) => row.getAttribute("data-reason"))).toEqual([
      "REPAIRS",
      "OFFICE",
      "TOLLS",
    ]);
    expect(text("result-story")).not.toMatch(/rose|fell|better|worse|calculation/);
  });

  it("reads a real zero as neither profit nor loss", () => {
    const base = testOverview();
    show({
      ...base,
      period: { ...base.period, revenueMinor: 100_000, expenseMinor: 100_000, profitMinor: 0 },
      changes: [categoryChange("FUEL", "Fuel", "Carburant", 100_000, 0)],
    });
    expect(text("result-sentence")).toBe("1–9 October: no profit and no loss.");
  });

  it("speaks of expenses only to a fleet with no revenue", () => {
    show(internalFleetOverview(), "costs");
    expect(text("result-sentence")).toBe("1–9 October: 7 690 000 FCFA of expenses.");
    expect(text("result-comparison")).toBe("That is 760 000 FCFA more than 1–9 September, which had 6 930 000 FCFA of expenses.");
    expect(text("result-story")).not.toMatch(/profit|loss/i);
  });

  it("reads in French without a raw code or an English word", async () => {
    await i18n.changeLanguage("fr-CM");
    show(testOverview({ stockMoves }));
    expect(text("result-comparison")).toMatch(/^C’est 100 000 FCFA de moins bien que sur la période 1–9 September, qui avait un bénéfice de/);
    expect(text("result-story")).not.toMatch(/FUEL|REPAIRS|dashboard\./);
    await i18n.changeLanguage("en");
  });
});
