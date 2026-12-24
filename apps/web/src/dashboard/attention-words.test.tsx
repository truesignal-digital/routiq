// @vitest-environment jsdom
import type { TodoRow } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { i18n } from "../i18n/index.js";
import { todoItem } from "./attention-words.js";

beforeAll(async () => {
  await i18n.changeLanguage("en");
});
afterAll(async () => {
  await i18n.changeLanguage("fr-CM");
});

const plain = (text: string) => text.replace(/\s/g, " ");

describe("To do words", () => {
  it("says a fuel outlier in one sentence with its figures, and opens the vehicle (#668)", () => {
    const row: TodoRow = {
      code: "FUEL_PER_KM_HIGH",
      severity: "WARNING",
      link: { kind: "asset", id: "a7", number: null },
      asset: { id: "a7", assetCode: "VH007" },
      branchId: null,
      since: "2026-10-01T00:00:00.000Z",
      params: { amountMinor: 360, currency: "XAF", medianMinor: 290, percentAbove: 24 },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe("VH007 spends 24% more on fuel per km than the fleet");
    expect(plain(String(item.detail))).toMatch(/^360 FCFA per km · the others around 290 FCFA$/);
    expect(item.action).toEqual({ label: "Check the fuel", to: "/assets/a7" });
  });

  it("never starts the open-month sentence with a lower-case French month", async () => {
    const row: TodoRow = {
      code: "PERIOD_OPEN",
      severity: "INFO",
      link: { kind: "posting_period", id: "p10", number: "2026-10" },
      asset: null,
      branchId: null,
      since: "2026-11-01T00:00:00.000Z",
      params: { periodCode: "2026-10", submittedCount: 0, evidenceMissingCount: 1, olderOpenCount: 0 },
    };
    await i18n.changeLanguage("fr-CM");
    expect(todoItem(row, i18n.t.bind(i18n), "fr-CM").title).toBe("Mois à clôturer : octobre 2026");
    await i18n.changeLanguage("en");
    expect(todoItem(row, i18n.t.bind(i18n), "en").title).toBe("October 2026 is not closed");
  });

  it("says a month with nothing left in its way in one line, naming the month in it", async () => {
    const row: TodoRow = {
      code: "PERIOD_OPEN",
      severity: "INFO",
      link: { kind: "posting_period", id: "p11", number: "2026-11" },
      asset: null,
      branchId: null,
      since: "2026-12-01T00:00:00.000Z",
      params: { periodCode: "2026-11", submittedCount: 0, evidenceMissingCount: 0, olderOpenCount: 0 },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe("November 2026: nothing left to approve, all receipts in");
    expect(item.detail).toBeUndefined();
    await i18n.changeLanguage("fr-CM");
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "fr-CM").title))).toBe(
      "Novembre 2026 : plus rien à approuver, tous les reçus sont là",
    );
    await i18n.changeLanguage("en");
  });

  it("counts several waiting expenses and says since when, without the text someone typed", () => {
    const row: TodoRow = {
      code: "ENTRIES_AWAITING_APPROVAL",
      severity: "WARNING",
      link: { kind: "approvals", id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-24T08:00:00.000Z",
      params: { count: 3, amountMinor: 2_410_000, currency: "XAF", description: "Repair awaiting approval: VH003" },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe("3 expenses to approve");
    expect(plain(String(item.detail))).toBe("2 410 000 FCFA · oldest since 24 December 2026");
  });

  it("never calls waiting revenue an expense", async () => {
    const row: TodoRow = {
      code: "ENTRIES_AWAITING_APPROVAL",
      severity: "WARNING",
      link: { kind: "approvals", id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-24T08:00:00.000Z",
      params: { count: 3, amountMinor: 900_000, currency: "XAF", direction: "REVENUE" },
    };
    expect(todoItem(row, i18n.t.bind(i18n), "en").title).toBe("3 revenue entries to approve");
    await i18n.changeLanguage("fr");
    expect(todoItem(row, i18n.t.bind(i18n), "fr").title).toBe("3 recettes à approuver");
    await i18n.changeLanguage("en");
  });

  it("names the one record that waits for a yes, and opens it", async () => {
    const row: TodoRow = {
      code: "WORK_ORDERS_TO_APPROVE",
      severity: "WARNING",
      link: { kind: "work_order", id: "wo1", number: null },
      asset: { id: "a3", assetCode: "VH003" },
      branchId: "b1",
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 1, days: 2, description: "Replace the clutch", amountMinor: 400_000, currency: "XAF" },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe("Work order to approve: VH003");
    expect(plain(String(item.detail))).toBe("Replace the clutch · 400 000 FCFA · 22 December 2026");
    expect(item.action).toEqual({ label: "See", to: "/assets/a3/maintenance", search: { panel: "work_order:wo1" } });
  });

  it.each([
    ["WORK_ORDERS_TO_APPROVE", "work_orders_to_approve", "3 work orders to approve", "3 ordres de travail à approuver"],
    ["REPAIRS_TO_APPROVE", "work_orders_to_approve", "3 finished repairs to approve", "3 réparations terminées à approuver"],
    ["PURCHASE_ORDERS_TO_APPROVE", "purchase_orders", "3 purchase orders to approve", "3 bons de commande à approuver"],
    ["TRANSFERS_TO_APPROVE", "transfer_orders", "3 transfers to approve", "3 transferts à approuver"],
    ["COUNTS_TO_APPROVE", "stock_counts", "3 store counts to approve", "3 inventaires à approuver"],
  ] as const)("counts several %s and opens their list across every branch", async (code, kind, english, french) => {
    const row: TodoRow = {
      code,
      severity: "WARNING",
      link: { kind, id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 3, days: 2 },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe(english);
    expect(item.action).toMatchObject({ search: { branch: "all" } });
    await i18n.changeLanguage("fr-CM");
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "fr-CM").title))).toBe(french);
    await i18n.changeLanguage("en");
  });
});
