import type { PurchaseDeliveryView, PurchaseOrderDetail, PurchaseOrderRevisionView } from "@routiq/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { factsOf, paperIn, rowsOf, tablesOf, totalsOf } from "../test/paper.js";
import { purchaseOrder } from "../test/purchase-order.js";
import { deliveryPaper, purchaseOrderPaper } from "./purchase-order-paper.js";

const awa = { principalId: "22222222-2222-4222-8222-222222222223", displayName: "Awa Ngono", scope: "WORKSPACE" as const };

function revision(over: Partial<PurchaseOrderRevisionView>): PurchaseOrderRevisionView {
  return {
    id: "99999999-9999-4999-8999-999999999999",
    revisionNo: 1,
    state: "APPROVED",
    supplierName: "Garage Akwa",
    totalMinor: 50_000,
    submittedBy: awa,
    submittedAt: "2026-12-22T06:00:00.000Z",
    decidedBy: awa,
    decidedAt: "2026-12-23T09:00:00.000Z",
    decisionKind: null,
    decisionNote: null,
    rejectedReason: null,
    ...over,
  };
}

afterAll(() => i18n.changeLanguage("fr-CM"));

describe("purchaseOrderPaper", () => {
  it("carries the lines, the total, and lines to write on for what nobody recorded", async () => {
    const paper = purchaseOrderPaper(purchaseOrder({ status: "APPROVED", revisions: [revision({})] }), await paperIn("fr"));
    expect(paper).toMatchObject({ title: "Bon de commande", number: "BC-0004", branch: "Douala", notice: undefined });
    expect(rowsOf(tablesOf(paper)[0])).toEqual([["1", "Filtre à huile", "10 pièces", "5 000 FCFA", "50 000 FCFA"]]);
    expect(totalsOf(tablesOf(paper)[0])).toEqual(["Total: 50 000 FCFA"]);
    expect(factsOf(paper)["Date de livraison convenue"]).toBeNull();
    expect(paper.signatures[1]).toMatchObject({ name: "Awa Ngono" });
  });

  it("says the revision from the second one on", async () => {
    const number = async (revisionNo: number, language: "fr" | "en") =>
      purchaseOrderPaper(purchaseOrder({ orderNumber: 42, revisionNo }), await paperIn(language)).number;
    expect(await number(1, "fr")).toBe("BC-0042");
    expect(await number(2, "fr")).toBe("BC-0042 rév. 2");
    expect(await number(2, "en")).toBe("PO-0042 rev. 2");
  });

  it.each<[string, Partial<PurchaseOrderDetail>, { title: string; detail?: string }]>([
    ["waiting", {}, { title: "Not approved yet: do not deliver" }],
    [
      "refused",
      { status: "REJECTED", revisions: [revision({ state: "REJECTED", rejectedReason: "Trop cher" })] },
      { title: "Rejected: do not deliver", detail: "Awa Ngono, on 23 December 2026. Reason: “Trop cher”." },
    ],
    [
      "cancelled",
      { status: "CANCELLED", cancellation: { by: awa, at: "2026-12-24T09:00:00.000Z", reason: "Doublon" } },
      { title: "Cancelled: do not deliver", detail: "Awa Ngono, on 24 December 2026. Reason: “Doublon”." },
    ],
  ])("says so when the order is %s, and names no approver", async (state, given, notice) => {
    const paper = purchaseOrderPaper(purchaseOrder(given), await paperIn("en"));
    expect(paper.notice).toEqual(notice);
    expect(paper.signatures[1]?.name).toBeUndefined();
    const over = state !== "waiting";
    expect(tablesOf(paper)[0]?.totals?.[0]?.struck).toBe(over);
    expect(paper.signatures.filter((box) => box !== null)).toHaveLength(over ? 1 : 3);
  });
});

describe("deliveryPaper", () => {
  it("lists the goods in the order's own sequence, whatever sequence the read gives", async () => {
    const [filter] = purchaseOrder().lines;
    const tyre = { ...filter!, lineKey: "66666666-6666-4666-8666-666666666667", lineNo: 2, item: { ...filter!.item, id: "11111111-1111-4111-8111-111111111112", name: "Pneu" } };
    const goods = (line: typeof tyre, quantity: number) => ({ lineKey: line.lineKey, item: line.item, quantity, movementId: line.lineKey });
    const delivery: PurchaseDeliveryView = {
      id: "33333333-3333-4333-8333-333333333333",
      economicDate: "2026-12-24",
      receivedBy: awa,
      receivedAt: "2026-12-24T10:00:00.000Z",
      deliveryNoteNumber: null,
      valueMinor: 45_000,
      accepted: [goods(tyre, 4), goods(filter!, 5)],
      refused: [{ item: filter!.item, quantity: 1, reason: "DAMAGED" }],
    };
    const earlier = { ...delivery, id: "33333333-3333-4333-8333-333333333334", receivedAt: "2026-12-23T10:00:00.000Z" };
    const paper = deliveryPaper(purchaseOrder({ lines: [filter!, tyre], deliveries: [delivery, earlier] }), delivery, await paperIn("en"));
    const [accepted, refused] = tablesOf(paper);
    expect(paper.number).toBe("PO-0004 / delivery 2");
    expect(rowsOf(accepted).map((row) => row[1])).toEqual(["Filtre à huile", "Pneu"]);
    expect(rowsOf(refused)).toHaveLength(1);
    expect(totalsOf(accepted)).toEqual(["Value of the delivery: 45 000 FCFA"]);
    expect(factsOf(paper)["Supplier's delivery note number"]).toBeNull();
  });
});
