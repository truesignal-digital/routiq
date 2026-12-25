// @vitest-environment jsdom
import type { WorkOrderDetail } from "@routiq/contracts";
import { cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { CostSoFar } from "./WorkOrderSheet.js";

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
