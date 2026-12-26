import type { FinancialEntryDetail, SettlementPayment } from "@routiq/contracts";
import { afterAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { DOUALA, factsOf, paperIn, rowsOf, tablesOf, totalsOf, wordsOf } from "../test/paper.js";
import { makeSettlement, PAYMENT_ID } from "../test/settlements.js";
import { entryPaper } from "./entry-paper.js";
import { paymentPaper } from "./payments/payment-paper.js";

const person = (displayName: string) => ({ principalId: "00000000-0000-4000-8000-00000000a001", displayName, scope: "WORKSPACE" as const });

function entry(over: Partial<FinancialEntryDetail> = {}): FinancialEntryDetail {
  return {
    id: "00000000-0000-4000-8000-000000000060",
    entryNumber: "DLA-2026-00012",
    direction: "EXPENSE",
    status: "POSTED",
    category: { code: "FUEL", labelFr: "Carburant", labelEn: "Fuel", layer: "DIRECT" },
    amountMinor: 145_000,
    currency: "XAF",
    economicDate: "2026-09-12",
    postingPeriodCode: null,
    isLatePosting: false,
    branchId: DOUALA.id,
    counterpartyName: null,
    paymentMethod: "CASH",
    estimateStatus: "ACTUAL",
    postedAt: null,
    rowVersion: 2,
    reversesEntryId: null,
    recordedBy: person("Amina"),
    evidence: { state: "NOT_SUPPLIED", artifactCount: 0 },
    litres: null,
    litresAboveTank: null,
    assetShareMinor: null,
    assetLinks: null,
    description: "Plein à Edéa",
    paymentReference: null,
    sourceReference: null,
    rejectedReason: null,
    rejection: null,
    reversedByEntryId: null,
    postings: [],
    evidenceFiles: [],
    cancellation: null,
    directionDecides: false,
    approver: null,
    approval: null,
    links: { activityId: null, activityNumber: null, workOrderId: null, workOrderAssetId: null, workOrderDescription: null },
    ...over,
  } as FinancialEntryDetail;
}

const payment = (over: Partial<SettlementPayment> = {}): SettlementPayment => ({
  id: PAYMENT_ID,
  direction: "OUT",
  amountMinor: 20_000,
  method: "CASH",
  reference: null,
  paidOn: "2026-12-21",
  countsOn: "2026-12-21",
  note: null,
  recordedBy: person("Amina"),
  recordedAt: "2026-12-21T09:00:00.000Z",
  reversesPaymentId: null,
  reasonCode: null,
  reasonText: null,
  cancelledByPaymentId: null,
  files: [],
  ...over,
});

afterAll(() => i18n.changeLanguage("fr-CM"));

describe("entryPaper", () => {
  it("leaves lines for who was paid, the litres and the amount in words", async () => {
    const paper = entryPaper(entry(), await paperIn("fr"));
    expect(paper).toMatchObject({ title: "Bon de dépense", number: "DLA-2026-00012", branch: "Douala", notice: undefined });
    expect(factsOf(paper)).toMatchObject({ "Payé à": null, Litres: null, "Montant en lettres": null, Catégorie: "Carburant" });
    expect(totalsOf(tablesOf(paper)[0])).toEqual(["Total: 145 000 FCFA"]);
    expect(paper.signatures.map((box) => box?.name ?? null)).toEqual(["Amina", null, null]);
  });

  it("says what was paid and what is left when somebody else paid", async () => {
    const settlement = makeSettlement({ paidMinor: 10_000, owed: { kind: "GIVE", amountMinor: 25_000 } });
    const totals = totalsOf(tablesOf(entryPaper(entry({ settlement }), await paperIn("en")))[0]);
    expect(totals).toHaveLength(3);
    expect(totals[2]).toContain("25 000 FCFA");
  });

  it.each<[Partial<FinancialEntryDetail>, string]>([
    [{ status: "SUBMITTED" }, "Not approved yet"],
    [{ status: "REJECTED", rejectedReason: "Sans reçu" }, "Rejected: this amount is not counted"],
    [{ status: "REVERSED" }, "Cancelled: this amount is no longer counted"],
  ])("says in words that the entry is $status", async (over, title) => {
    const { notice } = entryPaper(entry(over), await paperIn("en"));
    expect(notice?.title).toBe(title);
    if (over.rejectedReason != null) expect(notice?.detail).toContain(over.rejectedReason);
  });

  it.each(["REJECTED", "REVERSED"] as const)("strikes the money of a %s entry, and asks nobody to sign for it", async (status) => {
    const paper = entryPaper(entry({ status }), await paperIn("fr"));
    const [table] = tablesOf(paper);
    expect(table?.rows[0]?.at(-1)).toMatchObject({ struck: true });
    expect(table?.totals?.[0]).toMatchObject({ struck: true });
    expect(paper.signatures.map((box) => box?.label ?? null)).toEqual(["Enregistré par", null, null]);
  });
});

describe("paymentPaper", () => {
  const printed = { settlement: makeSettlement({ branchId: DOUALA.id }), cancellation: undefined, about: "Plein à Edéa", entryNumber: undefined };

  it("names who got the money, and leaves the expense's number to write when the page does not know it", async () => {
    const paper = paymentPaper({ ...printed, payment: payment() }, await paperIn("fr"));
    expect(paper).toMatchObject({ title: "Preuve de paiement", number: undefined });
    expect(factsOf(paper)).toMatchObject({ "Remis à": "Hervé", "N° de la dépense": null });
    expect(rowsOf(tablesOf(paper)[0])).toEqual([["Plein à Edéa", "20 000 FCFA"]]);
    expect(paper.signatures.map((box) => box?.name ?? null)).toEqual([null, "Hervé", "Amina"]);
  });

  it("turns the two sides round when the money comes back to the cash desk", async () => {
    const paper = paymentPaper({ ...printed, payment: payment({ direction: "IN", amountMinor: -5_000 }) }, await paperIn("fr"));
    expect(paper.title).toBe("Reçu de remboursement à la caisse");
    expect(paper.signatures[0]?.name).toBe("Hervé");
    expect(wordsOf(paper)).toContain("5 000 FCFA");
  });

  it("strikes a cancelled payment and says why", async () => {
    const cancellation = payment({ amountMinor: -20_000, reasonText: "Payé deux fois", reversesPaymentId: PAYMENT_ID });
    const paper = paymentPaper({ ...printed, payment: payment(), cancellation }, await paperIn("en"));
    expect(paper.notice?.title).toBe("Payment cancelled");
    expect(paper.notice?.detail).toContain("Payé deux fois");
    expect(tablesOf(paper)[0]?.rows[0]?.[1]).toMatchObject({ struck: true });
    expect(tablesOf(paper)[0]?.totals?.[0]).toMatchObject({ struck: true });
    expect(paper.signatures.map((box) => box?.name ?? null)).toEqual([null, null, "Amina"]);
    expect(paper.signatures.slice(0, 2)).toEqual([null, null]);
  });
});
