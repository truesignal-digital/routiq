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

  it("asks to close a month with nothing left in its way, and says why it is ready", async () => {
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
    expect(item.title).toBe("Close November 2026");
    expect(item.detail).toBe("Nothing to approve · every receipt in");
    expect(item.action?.to).toBe("/finance/periods/2026-11");
    await i18n.changeLanguage("fr-CM");
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "fr-CM").title))).toBe("Clôturer novembre 2026");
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
    expect(plain(String(item.detail))).toBe("2 410 000 FCFA · the oldest has waited since 24 December 2026");
  });

  it("says both dates of an expense recorded after its own day, and one when they are the same", async () => {
    const row = (economicDate: string): TodoRow => ({
      code: "ENTRIES_AWAITING_APPROVAL",
      severity: "WARNING",
      link: { kind: "approvals", id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-25T08:00:00.000Z",
      params: { count: 1, amountMinor: 1_960_000, currency: "XAF", description: "Six tyres", paidTo: "Garage Akwa", economicDate },
    });
    const detail = (economicDate: string, locale: string) =>
      plain(String(todoItem(row(economicDate), i18n.t.bind(i18n), locale).detail));
    expect(detail("2026-07-29", "en")).toBe("1 960 000 FCFA · Garage Akwa · dated 29 July 2026 · recorded on 25 December 2026");
    expect(detail("2026-12-25", "en")).toBe("1 960 000 FCFA · Garage Akwa · waiting since 25 December 2026");
    await i18n.changeLanguage("fr-CM");
    expect(detail("2026-07-29", "fr-CM")).toBe(
      "1 960 000 FCFA · Garage Akwa · datée du 29 juillet 2026 · saisie le 25 décembre 2026",
    );
    await i18n.changeLanguage("en");
  });

  it("keeps apart the same kind of entry when it waits for different people", () => {
    const row = (name: string): TodoRow => ({
      code: "ENTRIES_WITH_OTHERS",
      severity: "INFO",
      link: { kind: "approvals", id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-24T08:00:00.000Z",
      params: { count: 1, amountMinor: 2_000_000, currency: "XAF", direction: "EXPENSE" },
      waitsFor: { people: [{ name, role: "DIRECTOR", isYou: false }], others: 0 },
    });
    const key = (name: string) => todoItem(row(name), i18n.t.bind(i18n), "en").key;
    expect(key("Emilienne")).not.toBe(key("Nadege"));
    expect(key("Emilienne")).toBe(key("Emilienne"));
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
    expect(item.title).toBe("Repair to approve: VH003");
    expect(plain(String(item.detail))).toBe("Replace the clutch · 400 000 FCFA · waiting since 22 December 2026");
    expect(item.action).toEqual({ label: "See", to: "/assets/a3/maintenance", search: { panel: "work_order:wo1" } });
  });

  it.each([
    [
      "REPAIRS_TO_FINISH",
      "work_order",
      { description: "Replace the clutch" },
      ["Repair to do: VH003", "Replace the clutch · waiting since 22 December 2026", "See the repair"],
      ["Réparation à faire : VH003", "Replace the clutch · attend depuis le 22 décembre 2026", "Voir la réparation"],
      "/assets/a3/maintenance",
    ],
    [
      "DELIVERIES_TO_RECEIVE",
      "purchase_order",
      { supplierName: "Pneus du Wouri" },
      ["Delivery to receive: Pneus du Wouri", "Ordered 22 December 2026", "Receive"],
      ["Livraison à recevoir : Pneus du Wouri", "Commandée le 22 décembre 2026", "Recevoir"],
      "/stock/orders/r1",
    ],
    [
      "TRANSFERS_TO_RECEIVE",
      "transfer_order",
      { fromBranch: "Douala", toBranch: "Yaoundé" },
      ["Transfer to receive: Douala → Yaoundé", "Sent 22 December 2026", "Confirm arrival"],
      ["Transfert à recevoir : Douala → Yaoundé", "Expédié le 22 décembre 2026", "Confirmer l’arrivée"],
      "/stock/transfers/r1",
    ],
  ] as const)("names the one %s and says what to do, and opens it", async (code, kind, params, english, french, to) => {
    const row: TodoRow = {
      code,
      severity: "INFO",
      link: { kind, id: "r1", number: null },
      asset: code === "REPAIRS_TO_FINISH" ? { id: "a3", assetCode: "VH003" } : null,
      branchId: "b1",
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 1, days: 2, ...params },
    };
    const words = (locale: string) => {
      const item = todoItem(row, i18n.t.bind(i18n), locale);
      return [item.title, item.detail, item.action?.label].map((part) => plain(String(part)));
    };
    expect(words("en")).toEqual(english);
    expect(todoItem(row, i18n.t.bind(i18n), "en").action?.to).toBe(to);
    await i18n.changeLanguage("fr-CM");
    expect(words("fr-CM")).toEqual(french);
    await i18n.changeLanguage("en");
  });

  it.each([
    [
      "COSTS_REFUSED",
      { kind: "work_order", id: "w9", number: "WO-0017" },
      ["Repair cost rejected: VH002", "Clutch · 140 000 FCFA · 22 December 2026", "See why"],
      ["Coût de réparation rejeté : VH002", "Clutch · 140 000 FCFA · 22 décembre 2026", "Voir pourquoi"],
      "work_order:w9",
    ],
    [
      "ENTRIES_REFUSED",
      { kind: "financial_entry", id: "e9", number: null },
      ["Your entry was rejected: Clutch", "140 000 FCFA · 22 December 2026", "See why"],
      ["Votre écriture a été rejetée : Clutch", "140 000 FCFA · 22 décembre 2026", "Voir pourquoi"],
      "/finance/entries/e9",
    ],
  ] as const)("says what was refused on a %s row and opens the record that says why", async (code, link, english, french, target) => {
    const row: TodoRow = {
      code,
      severity: "WARNING",
      link,
      asset: code === "COSTS_REFUSED" ? { id: "a2", assetCode: "VH002" } : null,
      branchId: "b1",
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 1, days: 2, amountMinor: 140_000, currency: "XAF", description: "Clutch" },
    };
    const words = (locale: string) => {
      const item = todoItem(row, i18n.t.bind(i18n), locale);
      return [item.title, item.detail, item.action?.label].map((part) => plain(String(part)));
    };
    expect(words("en")).toEqual(english);
    expect(JSON.stringify(todoItem(row, i18n.t.bind(i18n), "en").action)).toContain(target);
    await i18n.changeLanguage("fr-CM");
    expect(words("fr-CM")).toEqual(french);
    await i18n.changeLanguage("en");
  });

  it.each([
    ["REPAIRS_TO_FINISH", "work_orders_to_finish", "3 repairs to do", { status: "APPROVED" }],
    ["DELIVERIES_TO_RECEIVE", "purchase_orders", "3 deliveries to receive", { status: "APPROVED" }],
    ["ORDERS_TO_CORRECT", "purchase_orders", "3 rejected purchase orders to correct", { status: "REJECTED" }],
    ["TRANSFERS_TO_SEND", "transfer_orders", "3 transfers to send", { status: "APPROVED" }],
    ["TRANSFERS_TO_RECEIVE", "transfer_orders", "3 transfers to receive", { status: "IN_TRANSIT" }],
    ["TRANSFERS_TO_SETTLE", "transfer_orders", "3 transfers with something missing", { status: "IN_TRANSIT" }],
    ["COUNTS_TO_REDO", "stock_counts", "3 items to count again", { status: "RECOUNT" }],
  ] as const)("counts several %s and opens the list on them", (code, kind, title, filter) => {
    const row: TodoRow = {
      code,
      severity: "INFO",
      link: { kind, id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 3, days: 2 },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(item.title).toBe(title);
    expect(item.action).toMatchObject({ label: "See", search: { ...filter, branch: "all" } });
  });

  it.each([
    [["VH002", "VH003"], "VH002, VH003 · oldest waiting since 22 December 2026"],
    [["VH002", "VH003", "VH005", "VH009"], "VH002, VH003, VH005… · oldest waiting since 22 December 2026"],
  ])("names the trucks several repairs are for (%j)", (assetCodes, detail) => {
    const row: TodoRow = {
      code: "REPAIRS_TO_FINISH",
      severity: "INFO",
      link: { kind: "work_orders_to_finish", id: null, number: null },
      asset: null,
      branchId: null,
      since: "2026-12-22T08:00:00.000Z",
      params: { count: 4, days: 2, assetCodes },
    };
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "en").detail))).toBe(detail);
  });

  it("does not speak of approving when nobody can put a truck back on the road", () => {
    const row: TodoRow = {
      code: "VEHICLE_GROUNDED",
      severity: "CRITICAL",
      link: { kind: "asset", id: "a3", number: null },
      asset: { id: "a3", assetCode: "VH003" },
      branchId: "b1",
      since: "2026-12-22T08:00:00.000Z",
      params: { readyForRelease: true },
      waitsFor: { people: [], others: 0 },
    };
    const { detail } = todoItem(row, i18n.t.bind(i18n), "en");
    expect(detail).toMatch(/Nobody can do it yet$/);
    expect(detail).not.toMatch(/approve/);
  });

  it.each([
    ["WORK_ORDERS_TO_APPROVE", "work_orders_to_approve", "3 repairs to approve", "3 réparations à approuver"],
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

  it.each([
    ["MONEY_TO_GIVE", "Give 35 000 FCFA to Hervé", "Remettre 35 000 FCFA à Hervé"],
    ["MONEY_TO_TAKE_BACK", "Take back 35 000 FCFA from Hervé", "Récupérer 35 000 FCFA auprès de Hervé"],
    ["MONEY_TO_PAY", "Pay 35 000 FCFA to Hervé", "Payer 35 000 FCFA à Hervé"],
  ] as const)("says who and how much for %s, and opens the payment itself (#891)", async (code, english, french) => {
    const row: TodoRow = {
      code,
      severity: "INFO",
      link: { kind: "expense_settlement", id: "s1", number: null },
      asset: null,
      branchId: null,
      since: "2026-12-22T08:00:00.000Z",
      params: {
        paidTo: "Hervé",
        amountMinor: 35_000,
        currency: "XAF",
        days: 2,
        assetCodes: ["TR001"],
        description: "Rear light",
      },
    };
    const item = todoItem(row, i18n.t.bind(i18n), "en");
    expect(plain(String(item.title))).toBe(english);
    expect(plain(String(item.detail))).toMatch(/^TR001 · Rear light · Waiting since /);
    expect(item.action).toMatchObject({ to: "/finance/owed", search: { pay: "s1", branch: "all" } });
    await i18n.changeLanguage("fr-CM");
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "fr-CM").title))).toBe(french);
    await i18n.changeLanguage("en");
  });

  it("says a bill to pay has no name yet, and counts the ones past the oldest (#891)", () => {
    const row: TodoRow = {
      code: "MONEY_TO_PAY",
      severity: "INFO",
      link: { kind: "expense_settlement", id: "s1", number: null },
      asset: null,
      branchId: null,
      since: "2026-12-22T08:00:00.000Z",
      params: { amountMinor: 35_000, currency: "XAF", days: 2 },
    };
    expect(plain(String(todoItem(row, i18n.t.bind(i18n), "en").title))).toBe("Pay 35 000 FCFA, name missing");
    const others = todoItem(
      { ...row, link: { kind: "owed", id: null, number: null }, params: { ...row.params, count: 4 } },
      i18n.t.bind(i18n),
      "en",
    );
    expect(others.title).toBe("4 more bills to pay");
    expect(others.action).toMatchObject({ to: "/finance/owed", search: { branch: "all" } });
    expect(others.action?.search).not.toHaveProperty("pay");
  });
});
