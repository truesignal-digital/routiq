import { randomUUID } from "node:crypto";
import type { FinancialEntryListResponse, SupplierListItem, SupplierSpendResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

interface SupplierListResponse {
  items: SupplierListItem[];
  nextCursor: string | null;
}

/**
 * GET /v1/suppliers and GET /v1/finance/supplier-spend (#754, ADR-0016), plus
 * the entries list's `supplier` filter that opens a report row.
 */
describe("supplier reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let driver: Actor;
  let otherDriver: Actor;
  let technician: Actor;
  let cashierYaounde: Actor;

  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);

  async function register(displayName: string, kind = "GARAGE"): Promise<string> {
    const supplierId = randomUUID();
    await api.ok(director.token, "register-supplier", { supplierId, displayName, kind });
    return supplierId;
  }

  async function spend(actor: Actor, amountMinor: number, opts: { supplierId?: string; counterpartyName?: string; branchCode?: string } = {}) {
    const entryId = randomUUID();
    const reply = await api.ok(
      actor.token,
      "record-expense",
      {
        entryId,
        branchCode: opts.branchCode ?? "DLA",
        categoryCode: "FUEL",
        economicDate: today,
        amountMinor,
        paymentMethod: "CASH",
        postings: [{ amountMinor }],
        ...(opts.supplierId === undefined ? {} : { supplierId: opts.supplierId }),
        ...(opts.counterpartyName === undefined ? {} : { counterpartyName: opts.counterpartyName }),
      },
      {},
      2,
    );
    expect(reply.recordStatus).toBe("POSTED");
    return entryId;
  }

  async function report(actor: Actor): Promise<SupplierSpendResponse> {
    const response = await api.get(actor.token, `/v1/finance/supplier-spend?month=${month}`);
    expect(response.status).toBe(200);
    return response.body as SupplierSpendResponse;
  }

  async function ledgerExpenses(actor: Actor): Promise<number> {
    const response = await api.get(
      actor.token,
      `/v1/finance/entries?status=LEDGER&direction=EXPENSE&economicMonth=${month}&view=books&limit=100`,
    );
    expect(response.status).toBe(200);
    const body = response.body as FinancialEntryListResponse;
    expect(body.nextCursor).toBeNull();
    return body.entries.reduce((sum, entry) => sum + entry.amountMinor, 0);
  }

  let garage: string;
  let station: string;
  let parts: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    otherDriver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });

    const yaoundeId = randomUUID();
    await api.ok(director.token, "create-branch", { branchId: yaoundeId, code: "YDE", name: "Yaoundé" });
    cashierYaounde = await seedActor(ctx.db, { workspaceId, role: "CASHIER", branchIds: [yaoundeId] });

    garage = await register("Garage Central Bonabéri", "GARAGE");
    station = await register("Total Akwa", "FUEL_STATION");
    parts = await register("Pièces Deïdo", "PARTS_SELLER");
    const closed = await register("Garage Fermé", "GARAGE");
    await api.ok(director.token, "update-supplier", { supplierId: closed, active: false }, { expectedVersion: 1 });

    // Douala: the drivers' fuel and repairs, linked and typed.
    await spend(driver, 30_000, { supplierId: station });
    await spend(driver, 20_000, { supplierId: garage });
    await spend(otherDriver, 50_000, { supplierId: garage });
    await spend(driver, 5_000, { counterpartyName: "Vendeur du marché" });
    await spend(finance, 40_000);
    // One cancelled: the original and its negative row both count, netting 0.
    const cancelled = await spend(finance, 15_000, { supplierId: station });
    await api.ok(
      finance.token,
      "reverse-entry",
      { originalEntryId: cancelled, reversalEntryId: randomUUID(), reasonCode: "ENTERED_TWICE" },
      { expectedVersion: 1 },
      2,
    );
    // Yaoundé: the counter's own branch.
    await spend(director, 70_000, { supplierId: parts, branchCode: "YDE" });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  describe("GET /v1/suppliers", () => {
    it("lists active suppliers by name, for every role that records expenses", async () => {
      for (const actor of [director, driver, technician, cashierYaounde]) {
        const response = await api.get(actor.token, "/v1/suppliers");
        expect(response.status).toBe(200);
        const body = response.body as SupplierListResponse;
        expect(body.items.map((item) => item.displayName)).toEqual([
          "Garage Central Bonabéri",
          "Pièces Deïdo",
          "Total Akwa",
        ]);
      }
    });

    it("words the type as the company does, and finds suppliers by type and town", async () => {
      const supplierId = randomUUID();
      await api.ok(
        director.token,
        "register-supplier",
        { supplierId, displayName: "Chez Paul", type: { label: "Vendeur de pneus" }, town: "Kribi", contactName: "Paul" },
        {},
        2,
      );
      const names = async (query: string) =>
        ((await api.get(driver.token, `/v1/suppliers?${query}`)).body as SupplierListResponse).items.map((item) => item.displayName);

      const [item] = ((await api.get(driver.token, "/v1/suppliers?q=chez")).body as SupplierListResponse).items;
      expect(item).toMatchObject({
        kind: "VENDEUR_DE_PNEUS",
        type: { code: "VENDEUR_DE_PNEUS", labelFr: "Vendeur de pneus", labelEn: "Vendeur de pneus" },
        contactName: "Paul",
        town: "Kribi",
        email: null,
      });
      expect(await names("q=PNEUS")).toEqual(["Chez Paul"]);
      expect(await names("q=kribi")).toEqual(["Chez Paul"]);
      expect(await names("kind=VENDEUR_DE_PNEUS")).toEqual(["Chez Paul"]);
      expect(await names("q=fuel%20station")).toEqual(["Total Akwa"]);
      expect(await names("status=INACTIVE")).toEqual(["Garage Fermé"]);

      await api.ok(director.token, "update-supplier", { supplierId, active: false }, { expectedVersion: 1 }, 2);
    });

    it("shows inactive suppliers only when asked", async () => {
      const response = await api.get(director.token, "/v1/suppliers?includeInactive=true");
      const body = response.body as SupplierListResponse;
      expect(body.items.find((item) => item.displayName === "Garage Fermé")).toMatchObject({
        active: false,
        rowVersion: 2,
        kind: "GARAGE",
        phone: null,
      });
    });

    it("searches the name without case or extra spaces, and filters by kind", async () => {
      const search = await api.get(driver.token, `/v1/suppliers?q=${encodeURIComponent("  CENTRAL   bona")}`);
      expect((search.body as SupplierListResponse).items.map((item) => item.id)).toEqual([garage]);
      const byKind = await api.get(driver.token, "/v1/suppliers?kind=FUEL_STATION");
      expect((byKind.body as SupplierListResponse).items.map((item) => item.id)).toEqual([station]);
    });

    it("pages with a keyset cursor", async () => {
      const first = (await api.get(director.token, "/v1/suppliers?limit=2")).body as SupplierListResponse;
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = (
        await api.get(director.token, `/v1/suppliers?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
      ).body as SupplierListResponse;
      expect(second.items.map((item) => item.displayName)).toEqual(["Total Akwa"]);
      expect(second.nextCursor).toBeNull();
    });
  });

  describe("GET /v1/finance/supplier-spend", () => {
    it("sums each supplier's posted expenses, reversals subtracting, the unlinked row last, and matches the ledger", async () => {
      const body = await report(director);
      expect(body.month).toBe(month);
      expect(body.currency).toBe("XAF");
      expect(body.rows.map((row) => [row.supplier?.displayName ?? null, row.amountMinor, row.entryCount])).toEqual([
        ["Garage Central Bonabéri", 70_000, 2],
        ["Pièces Deïdo", 70_000, 1],
        // An entry and its same-month cancellation fold into one line.
        ["Total Akwa", 30_000, 2],
        [null, 45_000, 2],
      ]);
      const rowSum = body.rows.reduce((sum, row) => sum + row.amountMinor, 0);
      expect(body.totalMinor).toBe(rowSum);
      expect(body.totalMinor).toBe(await ledgerExpenses(director));
    });

    it("shows a driver only the expenses they recorded", async () => {
      const body = await report(driver);
      expect(body.rows.map((row) => [row.supplier?.id ?? null, row.amountMinor])).toEqual([
        [station, 30_000],
        [garage, 20_000],
        [null, 5_000],
      ]);
      expect(body.totalMinor).toBe(55_000);
      expect(body.totalMinor).toBe(await ledgerExpenses(driver));
    });

    it("keeps a branch-scoped role inside its branches", async () => {
      const body = await report(cashierYaounde);
      expect(body.rows.map((row) => [row.supplier?.id ?? null, row.amountMinor])).toEqual([[parts, 70_000]]);
      expect(body.totalMinor).toBe(await ledgerExpenses(cashierYaounde));
    });

    it("is not the workshop's, and refuses a malformed month", async () => {
      expect((await api.get(technician.token, `/v1/finance/supplier-spend?month=${month}`)).status).toBe(403);
      expect((await api.get(director.token, "/v1/finance/supplier-spend?month=2026-13")).status).toBe(400);
    });
  });

  describe("entries list", () => {
    it("names each entry's supplier and opens a report row by supplier or NONE", async () => {
      const bySupplier = (
        await api.get(director.token, `/v1/finance/entries?status=LEDGER&economicMonth=${month}&view=books&supplier=${garage}`)
      ).body as FinancialEntryListResponse;
      expect(bySupplier.entries).toHaveLength(2);
      expect(bySupplier.entries.every((entry) => entry.supplierId === garage)).toBe(true);
      expect(bySupplier.entries.every((entry) => entry.counterpartyName === "Garage Central Bonabéri")).toBe(true);

      const none = (
        await api.get(director.token, `/v1/finance/entries?status=LEDGER&direction=EXPENSE&economicMonth=${month}&view=books&supplier=NONE`)
      ).body as FinancialEntryListResponse;
      expect(none.entries.map((entry) => entry.amountMinor).sort()).toEqual([40_000, 5_000].sort());
      expect(none.entries.every((entry) => entry.supplierId === null)).toBe(true);
    });

    it("names the supplier on the entry detail", async () => {
      const list = (
        await api.get(director.token, `/v1/finance/entries?supplier=${parts}`)
      ).body as FinancialEntryListResponse;
      const detail = await api.get(director.token, `/v1/finance/entries/${list.entries[0]!.id}`);
      expect(detail.body).toMatchObject({ supplierId: parts, counterpartyName: "Pièces Deïdo" });
    });
  });

  describe("with FINANCE off", () => {
    it("refuses the report and keeps the supplier list", async () => {
      await setModule(ctx.db, workspaceId, "FINANCE", false);
      try {
        const refused = await api.get(director.token, `/v1/finance/supplier-spend?month=${month}`);
        expect(refused.status).toBe(403);
        expect(refused.body).toMatchObject({ error: { code: "MODULE_DISABLED" } });
        const list = await api.get(driver.token, "/v1/suppliers");
        expect(list.status).toBe(200);
        expect((list.body as SupplierListResponse).items).toHaveLength(3);
        // The core command keeps working too.
        await register("Garage Sans Finance");
      } finally {
        await setModule(ctx.db, workspaceId, "FINANCE", true);
      }
    });
  });
});
