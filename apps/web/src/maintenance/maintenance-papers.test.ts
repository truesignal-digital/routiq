import type { WorkOrderDetail } from "@routiq/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { DOUALA, factsOf, paperIn, rowsOf, tablesOf, totalsOf, wordsOf } from "../test/paper.js";
import { problemReportPaper } from "./problem-report-paper.js";
import { workOrderPaper } from "./work-order-paper.js";

const person = (displayName: string) => ({ principalId: "22222222-2222-4222-8222-222222222222", displayName, scope: "WORKSPACE" as const });
const all = { estimate: true, actual: true };

function workOrder(over: Partial<WorkOrderDetail> = {}): WorkOrderDetail {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    number: 7,
    status: "APPROVED",
    description: "Changer les plaquettes avant",
    asset: { id: "11111111-1111-4111-8111-111111111113", assetCode: "VH003", registrationNumber: "LT 123 AB" } as WorkOrderDetail["asset"],
    branch: DOUALA,
    expectedCostMinor: 80_000,
    actualCostMinor: null,
    declaredCostMinor: null,
    costOutcome: null,
    costToCome: null,
    currency: "XAF",
    issue: null,
    createdAt: "2026-12-20T08:00:00.000Z",
    completedAt: null,
    cancelledAt: null,
    rejectedAt: null,
    rejectReason: null,
    rejectedBy: null,
    completionRejectReason: null,
    sentBack: null,
    takenBy: person("Paul Essomba"),
    rowVersion: 1,
    createdBy: person("Hervé Nkoulou"),
    completedBy: null,
    summary: null,
    cancelReason: null,
    resolveLinkedIssue: false,
    createdByCommandId: "33333333-3333-4333-8333-333333333334",
    chronologie: [],
    costLines: [],
    pendingCostLines: [],
    refusedCostLines: [],
    otherBranchesCostMinor: 0,
    ...over,
  };
}

const cost = (amountMinor: number, description: string) => ({
  postingId: description,
  entryId: description,
  entryNumber: "DLA-2026-00001",
  description,
  amountMinor,
  currency: "XAF",
  economicDate: "2026-12-21",
});

afterAll(() => i18n.changeLanguage("fr-CM"));

describe("workOrderPaper", () => {
  it("leaves the work, the parts and who approved to write while the repair runs", async () => {
    const paper = workOrderPaper(workOrder(), all, await paperIn("fr"));
    expect(paper).toMatchObject({ title: "Ordre de travail", number: "OT-0007", notice: undefined });
    expect(paper.blocks).toContainEqual(expect.objectContaining({ kind: "text", text: null, lines: 5 }));
    expect(tablesOf(paper)[0]).toMatchObject({ title: "Pièces pas encore saisies dans ROUTIQ", rows: [], blankRows: 5 });
    expect(paper.signatures[1]?.name).toBeUndefined();
  });

  it("carries no amount for a reader who sees no repair cost", async () => {
    const paper = workOrderPaper(
      workOrder({ status: "COMPLETED", completedAt: "2026-12-22T08:00:00.000Z", actualCostMinor: 75_000, costLines: null, pendingCostLines: null, refusedCostLines: null, otherBranchesCostMinor: null }),
      { estimate: false, actual: false },
      await paperIn("en"),
    );
    expect(wordsOf(paper)).not.toMatch(/FCFA|75 000|80 000/);
    expect(tablesOf(paper)).toHaveLength(0);
  });

  it("adds up to the actual cost the screen shows, waiting lines included, and leaves out what was refused", async () => {
    const paper = workOrderPaper(
      workOrder({
        costLines: [{ ...cost(50_000, "Plaquettes"), entryStatus: "POSTED" }],
        pendingCostLines: [{ ...cost(10_000, "Main d'œuvre"), entryStatus: "SUBMITTED" }],
        refusedCostLines: [
          { ...cost(99_000, "Taxi"), entryStatus: "REJECTED", reason: null, rejectedBy: person("Awa Ngono"), rejectedAt: "2026-12-22T08:00:00.000Z" },
        ],
        otherBranchesCostMinor: 5_000,
      }),
      all,
      await paperIn("en"),
    );
    const costs = tablesOf(paper).at(-1);
    expect(rowsOf(costs).map((row) => row.at(-1))).toEqual(["50 000 FCFA", "10 000 FCFA", "99 000 FCFA", "5 000 FCFA"]);
    expect(costs?.rows[2]?.[2]).toMatchObject({ struck: true });
    expect(totalsOf(costs)).toEqual(["Total: 65 000 FCFA"]);
  });

  it.each<[Partial<WorkOrderDetail>, string]>([
    [{ status: "SUBMITTED" }, "Pas encore approuvé"],
    [{ status: "COMPLETION_SUBMITTED" }, "Travaux finis, pas encore approuvés"],
    [{ status: "REJECTED", rejectedBy: person("Awa Ngono"), rejectedAt: "2026-12-22T08:00:00.000Z", rejectReason: "Trop cher" }, "Rejeté"],
    [{ status: "CANCELLED", cancelledAt: "2026-12-22T08:00:00.000Z", cancelReason: "Doublon" }, "Annulé"],
  ])("says in words that the order is $status", async (over, title) => {
    const paper = workOrderPaper(workOrder(over), all, await paperIn("fr"));
    expect(paper.notice?.title).toBe(title);
    const reason = over.rejectReason ?? over.cancelReason;
    if (reason != null) {
      expect(paper.notice?.detail).toContain(reason);
      expect(tablesOf(paper)).toHaveLength(0);
      expect(paper.signatures.map((box) => box?.name ?? null)).toEqual(["Hervé Nkoulou", null, null]);
      expect(paper.signatures.slice(1)).toEqual([null, null]);
      expect(paper.blocks[0]).toMatchObject({ facts: expect.arrayContaining([expect.objectContaining({ label: "Coût prévu", struck: true })]) });
    }
  });

  it("asks for no approval on a finished repair nobody had to approve", async () => {
    const paper = workOrderPaper(workOrder({ status: "COMPLETED", completedAt: "2026-12-22T08:00:00.000Z" }), all, await paperIn("fr"));
    expect(paper.signatures[1]).toBeNull();
    expect(paper.signatures[2]?.name).toBe("Paul Essomba");
  });
});

describe("problemReportPaper", () => {
  it("is all lines and boxes, with the company's own kinds of problem", async () => {
    const paper = problemReportPaper(["Freins", "Moteur", "Autre"], await paperIn("fr"));
    expect(paper).toMatchObject({ title: "Fiche de problème", number: null, branch: "Douala", date: null, responsible: null });
    expect(Object.values(factsOf(paper)).every((value) => value === null)).toBe(true);
    expect(wordsOf(paper)).toContain('"choices":["Freins","Moteur","Autre"]');
  });
});
