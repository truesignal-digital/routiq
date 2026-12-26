// @vitest-environment jsdom
import type { WorkOrderCostLine, WorkOrderDetail } from "@routiq/contracts";
import { cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { CostSoFar, WorkOrderCosts } from "./WorkOrderSheet.js";

beforeAll(() => i18n.changeLanguage("en"));
afterAll(() => i18n.changeLanguage("fr-CM"));
afterEach(cleanup);

type Costs = { counted?: number[]; waiting?: number[]; otherBranches?: number };

function said({ counted = [], waiting = [], otherBranches = 0 }: Costs) {
  const lines = (amounts: number[]) => amounts.map((amountMinor) => ({ amountMinor }));
  const detail = {
    currency: "XAF",
    costLines: lines(counted),
    pendingCostLines: lines(waiting),
    otherBranchesCostMinor: otherBranches,
  } as unknown as WorkOrderDetail;
  const { container } = render(<CostSoFar detail={detail} locale="en" none="Not recorded" />);
  return (container.textContent ?? "").replace(/\u00a0/g, " ");
}

describe("CostSoFar", () => {
  it.each<[string, Costs, string]>([
    ["nothing recorded", {}, "Not recorded"],
    ["everything still to approve", { waiting: [310_000] }, "310 000 FCFA, to approve"],
    ["part of it counted", { counted: [50_000], waiting: [310_000] }, "360 000 FCFA so far"],
    ["money recorded in other branches", { waiting: [10_000], otherBranches: 40_000 }, "50 000 FCFA so far"],
  ])("says what a repair has cost before it is finished: %s", (_case, costs, words) => {
    expect(said(costs)).toBe(words);
  });
});

describe("WorkOrderCosts", () => {
  const line = (id: string, names: string[]): WorkOrderCostLine => ({
    postingId: id,
    entryId: `entry-${id}`,
    entryNumber: `DLA-${id}`,
    description: null,
    amountMinor: 35_000,
    currency: "XAF",
    economicDate: "2026-12-20",
    entryStatus: "POSTED",
    files: names.map((name) => ({ artifactId: name, mimeType: "image/jpeg", sizeBytes: 2048, originalFileName: name })),
  });
  const costs = (costLines: WorkOrderCostLine[]) =>
    render(<WorkOrderCosts detail={{ currency: "XAF", costLines } as unknown as WorkOrderDetail} locale="en" />);

  it("shows the receipts under the costs, each once when a close recorded several expenses", () => {
    costs([line("1", ["pads.jpg"]), line("2", ["pads.jpg", "oil.jpg"])]);
    expect(screen.getAllByText("Receipt attached")).toHaveLength(1);
    expect(screen.getAllByText(/\.jpg$/).map((name) => name.textContent)).toEqual(["pads.jpg", "oil.jpg"]);
  });

  it("says nothing of a receipt when none may be read", () => {
    costs([line("1", [])]);
    expect(screen.queryByText("Receipt attached")).toBeNull();
  });
});
