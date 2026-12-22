import { randomUUID } from "node:crypto";
import type { StockMovementListResponse, TransferOrderDetail, TransferOrderListResponse } from "@routiq/contracts";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  branches,
  categories,
  financialEntries,
  financialPostings,
  stockBuckets,
  stockLocations,
  stockMovements,
  transferConfirmations,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const TODAY = new Date().toISOString().slice(0, 10);

/**
 * Transfer orders (docs/specs/stock-management.md): either end asks, the source
 * branch decides, sends and settles, the destination counts, and Money moves the
 * value from one branch to the other.
 */
describe("transfer orders", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let douala: string;
  let yaounde: string;
  let director: Actor;
  let doualaAdmin: Actor;
  let doualaTechnician: Actor;
  let yaoundeAdmin: Actor;
  let yaoundeTechnician: Actor;
  let garouaAdmin: Actor;
  let finance: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    ({ workspaceId, douala, yaounde } = await company());
    const [garoua] = await ctx.db.insert(branches).values({ workspaceId, code: "GAR", name: "Garoua" }).returning();
    const seat = (role: Actor["displayName"] & ("ADMIN" | "TECHNICIAN"), branchId: string) =>
      seedActor(ctx.db, { workspaceId, role, branchIds: [branchId] });
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    doualaAdmin = await seat("ADMIN", douala);
    doualaTechnician = await seat("TECHNICIAN", douala);
    yaoundeAdmin = await seat("ADMIN", yaounde);
    yaoundeTechnician = await seat("TECHNICIAN", yaounde);
    garouaAdmin = await seat("ADMIN", garoua!.id);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function company() {
    const seeded = await seedWorkspace(ctx.db);
    const id = seeded.workspace.id;
    const [other] = await ctx.db.insert(branches).values({ workspaceId: id, code: "YDE", name: "Yaoundé" }).returning();
    const [first] = await ctx.db
      .select()
      .from(branches)
      .where(and(eq(branches.workspaceId, id), eq(branches.code, "DLA")));
    await setModule(ctx.db, id, "INVENTORY", true);
    return { workspaceId: id, douala: first!.id, yaounde: other!.id };
  }

  /** A new part, with `quantity` in Douala's store at `unitCostMinor`. */
  async function stocked(quantity: number, unitCostMinor: number, by = director): Promise<string> {
    const itemId = randomUUID();
    await api.ok(by.token, "create-inventory-item", { id: itemId, name: `Pneu ${itemId}`, unit: "PIECE" });
    if (quantity > 0) await receive(itemId, quantity, unitCostMinor, by);
    return itemId;
  }

  async function receive(itemId: string, quantity: number, unitPriceMinor: number, by = director): Promise<void> {
    await api.ok(by.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity,
      unitPriceMinor,
      economicDate: TODAY,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
  }

  function request(itemId: string, quantity: number, extra: Record<string, unknown> = {}) {
    return {
      transferId: randomUUID(),
      sourceBranchCode: "DLA",
      destinationBranchCode: "YDE",
      lines: [{ lineKey: randomUUID(), itemId, quantity }],
      ...extra,
    };
  }

  async function submitted(itemId: string, quantity: number, by = yaoundeTechnician) {
    const payload = request(itemId, quantity);
    expect(await api.ok(by.token, "submit-transfer-order", payload)).toMatchObject({ recordStatus: "WAITING_APPROVAL" });
    return { transferId: payload.transferId, lineKey: payload.lines[0]!.lineKey, itemId };
  }

  type Transfer = Awaited<ReturnType<typeof submitted>>;

  async function approved(itemId: string, quantity: number, by = yaoundeTechnician, decider = doualaAdmin) {
    const transfer = await submitted(itemId, quantity, by);
    await api.ok(decider.token, "approve-transfer-order", { transferId: transfer.transferId }, { expectedVersion: 1 });
    return transfer;
  }

  function moved({ transferId, lineKey }: Transfer, quantity: number) {
    return { transferId, economicDate: TODAY, lines: [{ lineKey, movementId: randomUUID(), quantity }] };
  }

  function arrival(transfer: Transfer, quantity: number) {
    return {
      ...moved(transfer, quantity),
      confirmationId: randomUUID(),
      sourceEntryId: randomUUID(),
      destinationEntryId: randomUUID(),
    };
  }

  function settlement({ transferId, lineKey }: Transfer, outcome: string, quantity: number) {
    return {
      transferId,
      lineKey,
      settlementId: randomUUID(),
      outcome,
      quantity,
      reason: "Tombé du camion",
      economicDate: TODAY,
      movementId: randomUUID(),
      entryId: randomUUID(),
    };
  }

  async function sent(quantity: number, unitCostMinor: number): Promise<Transfer> {
    const transfer = await approved(await stocked(quantity, unitCostMinor), quantity);
    await api.ok(doualaTechnician.token, "dispatch-transfer", moved(transfer, quantity));
    return transfer;
  }

  async function detail(actor: Actor, transferId: string): Promise<TransferOrderDetail> {
    const reply = await api.get(actor.token, `/v1/transfer-orders/${transferId}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return reply.body as TransferOrderDetail;
  }

  async function bucket(itemId: string, branchId: string) {
    const [row] = await ctx.db
      .select({ quantity: stockBuckets.qtyOnHand, value: stockBuckets.totalValueMinor })
      .from(stockBuckets)
      .innerJoin(stockLocations, eq(stockLocations.id, stockBuckets.locationId))
      .where(and(eq(stockBuckets.itemId, itemId), eq(stockLocations.branchId, branchId)));
    return row === undefined ? null : { quantity: Number(row.quantity), value: Number(row.value) };
  }

  async function postings(entryId: string) {
    const rows = await ctx.db
      .select({
        branchId: financialEntries.branchId,
        kind: financialEntries.entryKind,
        status: financialEntries.status,
        category: categories.code,
        amount: financialPostings.amountMinor,
      })
      .from(financialEntries)
      .innerJoin(financialPostings, eq(financialPostings.financialEntryId, financialEntries.id))
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialEntries.id, entryId));
    return {
      branchId: rows[0]?.branchId,
      kind: rows[0]?.kind,
      status: rows[0]?.status,
      lines: Object.fromEntries(rows.map((row) => [row.category, Number(row.amount)])),
    };
  }

  async function movementCount(itemId: string): Promise<number> {
    const rows = await ctx.db.select({ id: stockMovements.id }).from(stockMovements).where(eq(stockMovements.itemId, itemId));
    return rows.length;
  }

  it("goes from request to complete, and Money follows the goods from one branch to the other", async () => {
    const itemId = await stocked(6, 100_000);
    await receive(itemId, 6, 200_000);
    const transfer = await submitted(itemId, 10);
    expect(await movementCount(itemId)).toBe(2);
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({
      status: "WAITING_APPROVAL",
      requestedUnits: 10,
      lines: [{ dispatchedQuantity: null, sourceOnHand: 12, carriedValueMinor: null }],
    });
    await api.ok(
      doualaAdmin.token,
      "approve-transfer-order",
      { transferId: transfer.transferId, note: "Vu" },
      { expectedVersion: 1 },
    );
    const out = moved(transfer, 10);
    expect(await api.ok(doualaTechnician.token, "dispatch-transfer", out)).toMatchObject({
      recordStatus: "IN_TRANSIT",
      warnings: [],
    });
    expect(await bucket(itemId, douala)).toEqual({ quantity: 2, value: 300_000 });
    expect(await bucket(itemId, yaounde)).toBeNull();

    const first = arrival(transfer, 9);
    const reply = await api.send(yaoundeTechnician.token, "confirm-transfer-arrival", first);
    expect(reply.body).toMatchObject({
      recordStatus: "IN_TRANSIT",
      warnings: [],
      children: [
        { entityType: "financial_entry", id: first.sourceEntryId, status: "POSTED" },
        { entityType: "financial_entry", id: first.destinationEntryId, status: "POSTED" },
      ],
    });
    expect(await bucket(itemId, yaounde)).toEqual({ quantity: 9, value: 1_350_000 });
    expect(await postings(first.sourceEntryId)).toEqual({
      branchId: douala,
      kind: "ALLOCATION",
      status: "POSTED",
      lines: { STOCK_PURCHASE: -1_350_000, STOCK_TRANSFER: 1_350_000 },
    });
    expect(await postings(first.destinationEntryId)).toEqual({
      branchId: yaounde,
      kind: "ALLOCATION",
      status: "POSTED",
      lines: { STOCK_PURCHASE: 1_350_000, STOCK_TRANSFER: -1_350_000 },
    });
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({
      status: "IN_TRANSIT",
      inTransitUnits: 1,
      decision: { approved: true, note: "Vu", by: { principalId: doualaAdmin.principalId } },
      dispatch: { by: { principalId: doualaTechnician.principalId }, lines: [{ quantity: 10, excessQuantity: 0 }] },
      lines: [{ dispatchedQuantity: 10, confirmedQuantity: 9, inTransitQuantity: 1, sourceOnHand: 2, carriedValueMinor: 1_500_000 }],
      confirmations: [{ id: first.confirmationId, lines: [{ quantity: 9, excessQuantity: 0 }] }],
    });

    expect(await api.ok(yaoundeAdmin.token, "confirm-transfer-arrival", arrival(transfer, 1))).toMatchObject({
      recordStatus: "COMPLETE",
    });
    expect(await bucket(itemId, yaounde)).toEqual({ quantity: 10, value: 1_500_000 });
    expect(await detail(yaoundeAdmin, transfer.transferId)).toMatchObject({ status: "COMPLETE", inTransitUnits: 0 });

    const movements = await api.get(yaoundeAdmin.token, `/v1/stock/movements?itemId=${itemId}`);
    expect((movements.body as StockMovementListResponse).items[0]).toMatchObject({
      kind: "TRANSFER_IN",
      transferOrder: { id: transfer.transferId },
    });
  });
});
