import type { StockIssueListItem, StockMovementDetail } from "@routiq/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { DOUALA, factsOf, paperIn, rowsOf, tablesOf, totalsOf, wordsOf } from "../test/paper.js";
import { transferInTransit, transferOrder } from "../test/transfer-order.js";
import { countSheetPaper } from "./count-sheet-paper.js";
import { issuePaper, workOrderIssuesPaper } from "./issue-paper.js";
import { receiptPaper } from "./receipt-paper.js";
import { transferOrderPaper } from "./transfer-order-paper.js";

const location = { id: "44444444-4444-4444-8444-444444444444", name: "Magasin principal", branchId: DOUALA.id };
const item = { id: "11111111-1111-4111-8111-111111111111", name: "Filtre à huile", unit: "PIECE" as const };

const receipt = (over: Partial<StockMovementDetail> = {}): StockMovementDetail => ({
  id: "22222222-2222-4222-8222-222222222222",
  movementNumber: 12,
  kind: "RECEIPT",
  opening: false,
  economicDate: "2026-12-10",
  quantity: 10,
  unitPriceMinor: 5_000,
  valueMinor: 50_000,
  currency: "XAF",
  supplierId: null,
  supplierName: null,
  warrantyStartDate: null,
  warrantyEndDate: null,
  warrantyKmLimit: null,
  flags: [],
  reversesMovementId: null,
  reversedByMovementId: null,
  location,
  asset: null,
  workOrder: null,
  returnedQuantity: null,
  purchaseOrder: null,
  transferOrder: null,
  item,
  reasonCode: null,
  reasonText: null,
  entry: null,
  evidence: [],
  createdAt: "2026-12-10T08:00:00.000Z",
  ...over,
});

const issue = (over: Partial<StockIssueListItem> = {}): StockIssueListItem => ({
  ...receipt(),
  movementNumber: 4,
  kind: "ISSUE",
  economicDate: "2026-12-14",
  quantity: -3,
  unitPriceMinor: 2_500,
  valueMinor: -7_500,
  asset: { id: "22222222-2222-4222-8222-222222222222", assetCode: "TRK-01", registrationNumber: "LT 123 AB" },
  workOrder: { id: "33333333-3333-4333-8333-333333333333", number: 7 },
  returnedQuantity: 0,
  ...over,
});

afterAll(() => i18n.changeLanguage("fr-CM"));

describe("transferOrderPaper", () => {
  it("leaves what was dispatched and received to write, and says it is not approved yet", async () => {
    const paper = transferOrderPaper(transferOrder(), await paperIn("en"));
    expect(paper.notice).toEqual({ title: "Not approved yet: nothing may leave" });
    expect(rowsOf(tablesOf(paper)[0])[0]).toEqual(["1", "Filtre à huile", "10 pieces", null, null]);
    expect(tablesOf(paper)[0]?.byHand).toBe(true);
    expect(paper.signatures.map((box) => box?.name ?? null)).toEqual([null, null, null]);
  });

  it("prints what was dispatched, and still leaves the received column to the store that counts", async () => {
    const paper = transferOrderPaper(transferInTransit(), await paperIn("fr"));
    expect(paper.notice).toBeUndefined();
    expect(rowsOf(tablesOf(paper)[0])[1]).toEqual(["2", "Pneu 315/80", "4 pièces", "4 pièces", null]);
    expect(paper.signatures[1]).toMatchObject({ name: "Awa Ngono" });
  });

  it("gives a refused transfer nothing to write in", async () => {
    const by = { principalId: "22222222-2222-4222-8222-222222222223", displayName: "Awa Ngono", scope: "WORKSPACE" as const };
    const paper = transferOrderPaper(
      transferOrder({ status: "REJECTED", decision: { approved: false, by, at: "2026-12-23T09:00:00.000Z", note: "Stock trop bas" } }),
      await paperIn("en"),
    );
    expect(paper.notice?.title).toBe("Rejected: nothing may leave");
    expect(paper.notice?.detail).toContain("Stock trop bas");
    expect(tablesOf(paper)[0]?.byHand).toBe(false);
    expect(paper.signatures).toEqual([null, null, null]);
  });
});

describe("receiptPaper", () => {
  it("carries prices only when the read sends them", async () => {
    const paper = await paperIn("fr");
    expect(totalsOf(tablesOf(receiptPaper(receipt(), paper))[0])).toEqual(["Total: 50 000 FCFA"]);
    const unpriced = receiptPaper(receipt({ unitPriceMinor: null, valueMinor: null }), paper);
    expect(tablesOf(unpriced)[0]?.columns).toHaveLength(3);
    expect(wordsOf(unpriced)).not.toContain("FCFA");
  });

  it("leaves a line for a supplier nobody recorded", async () => {
    expect(factsOf(receiptPaper(receipt(), await paperIn("en")))["Supplier"]).toBeNull();
  });

  it("says when the receipt was cancelled", async () => {
    const cancelled = receiptPaper(receipt({ reversedByMovementId: "x" }), await paperIn("fr"));
    expect(cancelled.notice?.title).toBe("Réception annulée : ces articles ne sont plus comptés");
    expect(tablesOf(cancelled)[0]?.totals?.[0]).toMatchObject({ struck: true });
    expect(cancelled.signatures).toEqual([null, null, null]);
  });
});

describe("issuePaper", () => {
  it("never carries what the items are worth, even when the read says it", async () => {
    const paper = issuePaper(issue(), await paperIn("fr"));
    expect(rowsOf(tablesOf(paper)[0])[0]?.at(-1)).toBe("3 pièces");
    expect(wordsOf(paper)).not.toMatch(/FCFA|7 500|2 500/);
  });

  it("puts everything one work order took on one sheet, oldest first, with what came back", async () => {
    const paper = workOrderIssuesPaper([issue({ movementNumber: 9 }), issue({ returnedQuantity: 1 })], 7, await paperIn("en"));
    expect(paper.number).toBe("WO-0007");
    expect(rowsOf(tablesOf(paper)[0]).map((row) => row[0])).toEqual(["#4", "#9"]);
    expect(wordsOf(paper)).toContain("Put back in the store: 1 piece");
    expect(paper.notice).toBeUndefined();
  });

  it("says when all of it went back to the store", async () => {
    const paper = issuePaper(issue({ returnedQuantity: 3 }), await paperIn("fr"));
    expect(paper.notice?.title).toBe("Tout a été remis au magasin");
  });
});

describe("countSheetPaper", () => {
  it("lists the items with nothing said of what ROUTIQ holds, and rows for what the list forgets", async () => {
    const held = [{ name: "Filtre à huile", unit: "PIECE" as const, quantity: 73 }];
    const paper = countSheetPaper(held, await paperIn("fr"));
    expect(rowsOf(tablesOf(paper)[0])).toEqual([["1", "Filtre à huile", expect.any(String), null, null]]);
    expect(wordsOf(paper)).not.toContain("73");
    expect(tablesOf(paper)[0]?.blankRows).toBe(3);
    expect(paper).toMatchObject({ number: null, branch: "Douala", date: null, responsible: null });
  });

  it("says that it lists every branch when none is chosen", async () => {
    expect(countSheetPaper([], await paperIn("en", {}, null)).branch).toBe("All my branches");
  });
});
