import { randomUUID } from "node:crypto";
import type { PurchaseOrderDetail, StockMovementListResponse } from "@routiq/contracts";
import { and, count, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  branches,
  categories,
  financialEntries,
  financialPostings,
  numberCounters,
  postingPeriods,
  purchaseReceipts,
  stockBuckets,
  stockMovements,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const today = new Date().toISOString().slice(0, 10);

interface OrderLine {
  lineKey: string;
  itemId: string;
  quantity: number;
  unitPriceMinor: number;
}

interface Refusal {
  lineKey?: string;
  itemId?: string;
  quantity: number;
  reason: "DAMAGED" | "WRONG_ITEM" | "OVER_ORDER";
}

function line(itemId: string, quantity: number, unitPriceMinor: number): OrderLine {
  return { lineKey: randomUUID(), itemId, quantity, unitPriceMinor };
}

function delivery(orderId: string, taken: [OrderLine, number][], refusals: Refusal[] = []) {
  return {
    orderId,
    receiptId: randomUUID(),
    entryId: randomUUID(),
    economicDate: today,
    lines: taken.map(([{ lineKey }, quantity]) => ({ lineKey, movementId: randomUUID(), quantity })),
    refusals,
  };
}

/** One workspace that buys parts, with the people who ask, approve and receive. */
async function purchasingWorkspace(ctx: Awaited<ReturnType<typeof createTestApp>>) {
  const api = apiClient(ctx.app);
  const seeded = await seedWorkspace(ctx.db);
  const workspaceId = seeded.workspace.id;
  const director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
  const admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
  const technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Tech Bonaberi" });
  await setModule(ctx.db, workspaceId, "INVENTORY", true);
  await setModule(ctx.db, workspaceId, "PURCHASING", true);
  const supplierId = randomUUID();
  await api.ok(admin.token, "register-supplier", { supplierId, displayName: "Garage Akwa", kind: "PARTS_SELLER" });

  async function newPart(name: string): Promise<string> {
    const id = randomUUID();
    await api.ok(admin.token, "create-inventory-item", { id, name, unit: "PIECE" });
    return id;
  }

  async function submitted(lines: OrderLine[]) {
    const ids = { orderId: randomUUID(), revisionId: randomUUID() };
    await api.ok(technician.token, "submit-purchase-order", { ...ids, branchCode: "DLA", supplierId, lines });
    return ids;
  }

  async function approved(lines: OrderLine[]): Promise<string> {
    const ids = await submitted(lines);
    await api.ok(admin.token, "approve-purchase-order", ids, { expectedVersion: 1 });
    return ids.orderId;
  }

  return { api, workspaceId, director, admin, technician, newPart, submitted, approved };
}

/**
 * Purchase orders, slice 2 (docs/specs/stock-management.md, ADR-0017): a
 * delivery puts into the store what was found in order, up to what the order
 * still expects, at the approved prices, and writes no expense.
 */
describe("receive-purchase-order", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let company: Awaited<ReturnType<typeof purchasingWorkspace>>;
  let admin: Actor;
  let technician: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    company = await purchasingWorkspace(ctx);
    ({ api, admin, technician } = company);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function detail(orderId: string): Promise<PurchaseOrderDetail> {
    const reply = await api.get(technician.token, `/v1/purchase-orders/${orderId}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return reply.body as PurchaseOrderDetail;
  }

  async function bucket(itemId: string) {
    const [row] = await ctx.db.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId));
    return row;
  }

  async function entryCount(): Promise<number> {
    const [row] = await ctx.db
      .select({ n: count() })
      .from(financialEntries)
      .where(eq(financialEntries.workspaceId, company.workspaceId));
    return row!.n;
  }

  async function postingsOf(entryId: string) {
    return ctx.db
      .select({ amountMinor: financialPostings.amountMinor, category: categories.code })
      .from(financialPostings)
      .innerJoin(categories, eq(categories.id, financialPostings.categoryId))
      .where(eq(financialPostings.financialEntryId, entryId))
      .orderBy(financialPostings.lineNo);
  }

  /** 8 tires at 150 000 and 4 filters at 5 000, approved. */
  async function tireOrder() {
    const tires = line(await company.newPart(`Pneu ${randomUUID()}`), 8, 150_000);
    const filters = line(await company.newPart(`Filtre ${randomUUID()}`), 4, 5_000);
    return { tires, filters, orderId: await company.approved([tires, filters]) };
  }

  it("takes the 7 sound tires, keeps the refused goods on the delivery and writes one allocation entry", async () => {
    const { tires, filters, orderId } = await tireOrder();
    const pads = await company.newPart("Plaquettes de frein");
    const entriesBefore = await entryCount();
    const payload = {
      ...delivery(orderId, [[tires, 7]], [
        { lineKey: tires.lineKey, quantity: 1, reason: "DAMAGED" },
        { itemId: pads, quantity: 2, reason: "WRONG_ITEM" },
      ]),
      deliveryNoteNumber: "BL-881",
    };
    const reply = await api.send(technician.token, "receive-purchase-order", payload);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body).toMatchObject({
      recordId: payload.receiptId,
      recordStatus: "RECEIVED",
      rowVersion: 3,
      warnings: [],
      children: [{ entityType: "financial_entry", id: payload.entryId, status: "POSTED" }],
    });

    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 7n, totalValueMinor: 1_050_000n });
    expect(await bucket(pads)).toBeUndefined();
    const read = await detail(orderId);
    expect(read).toMatchObject({
      status: "APPROVED",
      delivery: "PARTIAL",
      lines: [
        { lineKey: tires.lineKey, quantity: 8, receivedQuantity: 7 },
        { lineKey: filters.lineKey, quantity: 4, receivedQuantity: 0 },
      ],
    });
    expect(read.deliveries).toHaveLength(1);
    expect(read.deliveries[0]).toMatchObject({
      id: payload.receiptId,
      economicDate: today,
      deliveryNoteNumber: "BL-881",
      receivedBy: { principalId: technician.principalId },
      valueMinor: 1_050_000,
    });
    expect(read.deliveries[0]!.accepted).toMatchObject([
      { lineKey: tires.lineKey, item: { id: tires.itemId }, quantity: 7, movementId: payload.lines[0]!.movementId },
    ]);
    expect(read.deliveries[0]!.refused).toMatchObject([
      { item: { id: tires.itemId }, quantity: 1, reason: "DAMAGED" },
      { item: { id: pads }, quantity: 2, reason: "WRONG_ITEM" },
    ]);

    // One entry more, and it is the allocation: no expense was written.
    expect(await entryCount()).toBe(entriesBefore + 1);
    const [entry] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, payload.entryId));
    expect(entry).toMatchObject({ entryKind: "ALLOCATION", status: "POSTED", amountMinor: 0n });
    expect(await postingsOf(payload.entryId)).toEqual([
      { amountMinor: 1_050_000n, category: "STOCK_PURCHASE" },
      { amountMinor: -1_050_000n, category: "STOCK_RECEIVED_NOT_INVOICED" },
    ]);

    const movements = await api.get(technician.token, "/v1/stock/movements");
    expect(movements.status, JSON.stringify(movements.body)).toBe(200);
    expect(
      (movements.body as StockMovementListResponse).items.find((item) => item.id === payload.lines[0]!.movementId),
    ).toMatchObject({ purchaseOrder: { id: orderId, orderNumber: read.orderNumber } });
  });

  it("returns the first result to an exact retry and adds no stock", async () => {
    const { tires, orderId } = await tireOrder();
    const payload = delivery(orderId, [[tires, 3]]);
    const envelope = { commandId: randomUUID(), idempotencyKey: `delivery-${randomUUID()}` };
    const first = await api.ok(technician.token, "receive-purchase-order", payload, envelope);
    const again = await api.ok(technician.token, "receive-purchase-order", payload, envelope);
    expect(again).toMatchObject({ recordId: first.recordId, rowVersion: first.rowVersion, idempotentReplay: true });
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 3n, totalValueMinor: 450_000n });
    expect((await detail(orderId)).deliveries).toHaveLength(1);
  });

  it("takes only what is still expected when a second person records the whole delivery again", async () => {
    const { tires, filters, orderId } = await tireOrder();
    await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 7], [filters, 4]]));
    const second = delivery(orderId, [[tires, 7], [filters, 4]]);
    expect(await api.ok(admin.token, "receive-purchase-order", second)).toMatchObject({
      warnings: ["PURCHASE_RECEIPT_OVER_ORDER"],
    });
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 8n, totalValueMinor: 1_200_000n });
    expect(await bucket(filters.itemId)).toMatchObject({ qtyOnHand: 4n, totalValueMinor: 20_000n });
    const read = await detail(orderId);
    expect(read.delivery).toBe("COMPLETE");
    const recorded = read.deliveries.find(({ id }) => id === second.receiptId)!;
    expect(recorded.accepted).toMatchObject([{ lineKey: tires.lineKey, quantity: 1 }]);
    expect(recorded.refused).toMatchObject([
      { item: { id: tires.itemId }, quantity: 6, reason: "OVER_ORDER" },
      { item: { id: filters.itemId }, quantity: 4, reason: "OVER_ORDER" },
    ]);
    expect(await postingsOf(second.entryId)).toMatchObject([{ amountMinor: 150_000n }, { amountMinor: -150_000n }]);
  });

  it("queues two deliveries sent at once, so the store never takes more than the order", async () => {
    const { tires, orderId } = await tireOrder();
    await Promise.all(
      [technician, admin].map((actor) =>
        api.ok(actor.token, "receive-purchase-order", delivery(orderId, [[tires, 8]])),
      ),
    );
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 8n, totalValueMinor: 1_200_000n });
  });

  it("waits for a store's item before it holds any number, as an issue does, so the two cannot deadlock", async () => {
    const { tires, filters, orderId } = await tireOrder();
    await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 1], [filters, 1]]));
    for (const held of [tires, filters]) {
      let receiving: Promise<unknown> | undefined;
      await ctx.db.transaction(async (tx) => {
        await tx.select().from(stockBuckets).where(eq(stockBuckets.itemId, held.itemId)).for("update");
        receiving = api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 1], [filters, 1]]));
        await expect
          .poll(async () => {
            const blocked = await tx.execute(
              sql`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`,
            );
            return blocked.rows.length;
          })
          .toBe(1);
        const counters = await tx
          .select({ scope: numberCounters.scope })
          .from(numberCounters)
          .where(eq(numberCounters.workspaceId, company.workspaceId))
          .for("update", { skipLocked: true });
        const scopes = counters.map(({ scope }) => scope.split(":")[0]);
        expect(scopes).toEqual(expect.arrayContaining(["ENTRY", "STOCK_MOVEMENT"]));
      }).finally(() => receiving);
    }
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 3n });
  });

  it("is complete once the rest arrives", async () => {
    const { tires, filters, orderId } = await tireOrder();
    expect((await detail(orderId)).delivery).toBe("AWAITING");
    await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 7]]));
    expect((await detail(orderId)).delivery).toBe("PARTIAL");
    expect(
      await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 1], [filters, 4]])),
    ).toMatchObject({ warnings: [] });
    const read = await detail(orderId);
    expect(read.delivery).toBe("COMPLETE");
    expect(read.lines.map(({ receivedQuantity }) => receivedQuantity)).toEqual([8, 4]);
    expect(read.deliveries).toHaveLength(2);
  });

  it("keeps a delivery on an order cancelled meanwhile, and takes nothing", async () => {
    const { tires, orderId } = await tireOrder();
    await api.ok(admin.token, "cancel-purchase-order", { orderId, reason: "Fournisseur fermé" }, { expectedVersion: 2 });
    const entriesBefore = await entryCount();
    expect(
      await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 8]])),
    ).toMatchObject({ recordStatus: "RECEIVED", warnings: ["PURCHASE_RECEIPT_OVER_ORDER"], children: [] });
    expect(await bucket(tires.itemId)).toBeUndefined();
    expect(await entryCount()).toBe(entriesBefore);
    expect(await detail(orderId)).toMatchObject({
      status: "CANCELLED",
      delivery: null,
      deliveries: [{ valueMinor: 0, accepted: [], refused: [{ quantity: 8, reason: "OVER_ORDER" }] }],
    });
  });

  it("can no longer be cancelled, nor its movement reversed, once goods are in the store", async () => {
    const { tires, orderId } = await tireOrder();
    const payload = delivery(orderId, [[tires, 7]]);
    const { rowVersion } = await api.ok(technician.token, "receive-purchase-order", payload);
    expect(
      await api.send(admin.token, "cancel-purchase-order", { orderId, reason: "Trop tard" }, { expectedVersion: rowVersion }),
    ).toMatchObject({ status: 409, body: { error: { code: "PURCHASE_ORDER_ALREADY_RECEIVED" } } });
    expect(
      await api.send(admin.token, "reverse-stock-receipt", {
        reversalMovementId: randomUUID(),
        receiptMovementId: payload.lines[0]!.movementId,
        reversalEntryId: randomUUID(),
        reasonCode: "ENTERED_TWICE",
      }),
    ).toMatchObject({ status: 409, body: { error: { code: "STOCK_RECEIPT_FROM_ORDER", metadata: { orderId } } } });
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 7n });
  });

  it("lets the received tires be fitted at once, at what they entered at", async () => {
    const { tires, orderId } = await tireOrder();
    await api.ok(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 7]]));
    const assetId = await seedAsset(ctx.app, company.director.token, { assetCode: "LT-201" });
    const movementId = randomUUID();
    await api.ok(technician.token, "issue-stock", {
      movementId,
      entryId: randomUUID(),
      itemId: tires.itemId,
      quantity: 2,
      economicDate: today,
      assetId,
    });
    const [issued] = await ctx.db.select().from(stockMovements).where(eq(stockMovements.id, movementId));
    expect(issued).toMatchObject({ quantity: -2, valueMinor: -300_000n });
    expect(await bucket(tires.itemId)).toMatchObject({ qtyOnHand: 5n, totalValueMinor: 750_000n });
  });

  it("refuses an order not yet approved, a Technicien of another branch and a line the order does not have", async () => {
    const tires = line(await company.newPart("Pneu en attente"), 8, 150_000);
    const waiting = await company.submitted([tires]);
    expect(
      await api.send(technician.token, "receive-purchase-order", delivery(waiting.orderId, [[tires, 1]])),
    ).toMatchObject({ status: 409, body: { error: { code: "INVALID_STATE_TRANSITION", metadata: { from: "SUBMITTED" } } } });
    await api.ok(admin.token, "approve-purchase-order", waiting, { expectedVersion: 1 });

    const [yaounde] = await ctx.db
      .insert(branches)
      .values({ workspaceId: company.workspaceId, code: "YDE", name: "Yaoundé" })
      .returning({ id: branches.id });
    const elsewhere = await seedActor(ctx.db, {
      workspaceId: company.workspaceId,
      role: "TECHNICIAN",
      branchIds: [yaounde!.id],
    });
    expect(
      await api.send(elsewhere.token, "receive-purchase-order", delivery(waiting.orderId, [[tires, 1]])),
    ).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });

    const unknown = line(tires.itemId, 1, 1);
    for (const payload of [
      delivery(waiting.orderId, [[unknown, 1]]),
      delivery(waiting.orderId, [], [{ lineKey: unknown.lineKey, quantity: 1, reason: "DAMAGED" }]),
    ]) {
      expect(await api.send(technician.token, "receive-purchase-order", payload)).toMatchObject({
        status: 422,
        body: { error: { code: "REFERENCE_NOT_FOUND", metadata: { referenceId: unknown.lineKey } } },
      });
    }
    expect(await bucket(tires.itemId)).toBeUndefined();
  });

  it("values two lines of the same item at their own prices", async () => {
    const itemId = await company.newPart("Filtre à gasoil");
    const dear = line(itemId, 3, 5_000);
    const cheap = line(itemId, 2, 4_000);
    const orderId = await company.approved([dear, cheap]);
    const payload = delivery(orderId, [[cheap, 2], [dear, 3]]);
    await api.ok(technician.token, "receive-purchase-order", payload);
    expect(await bucket(itemId)).toMatchObject({ qtyOnHand: 5n, totalValueMinor: 23_000n });
    const rows = await ctx.db
      .select({ quantity: stockMovements.quantity, valueMinor: stockMovements.valueMinor })
      .from(stockMovements)
      .where(eq(stockMovements.itemId, itemId))
      .orderBy(stockMovements.movementNumber);
    expect(rows).toEqual([
      { quantity: 3, valueMinor: 15_000n },
      { quantity: 2, valueMinor: 8_000n },
    ]);
    expect(await postingsOf(payload.entryId)).toMatchObject([{ amountMinor: 23_000n }, { amountMinor: -23_000n }]);
  });
});

describe("receive-purchase-order in a locked month", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("is refused when the current month is locked, and writes nothing", async () => {
    const { api, workspaceId, technician, newPart, approved } = await purchasingWorkspace(ctx);
    const finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    const tires = line(await newPart("Pneu"), 8, 150_000);
    const orderId = await approved([tires]);
    const periodCode = today.slice(0, 7);
    const [current] = await ctx.db
      .select({ rowVersion: postingPeriods.rowVersion })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, workspaceId), eq(postingPeriods.periodCode, periodCode)));
    await api.ok(
      finance.token,
      "lock-period",
      { periodCode },
      current === undefined ? {} : { expectedVersion: current.rowVersion },
    );
    expect(
      await api.send(technician.token, "receive-purchase-order", delivery(orderId, [[tires, 8]])),
    ).toMatchObject({ status: 409, body: { error: { code: "PERIOD_LOCKED" } } });
    for (const table of [purchaseReceipts, stockMovements, financialEntries]) {
      const [row] = await ctx.db.select({ n: count() }).from(table).where(eq(table.workspaceId, workspaceId));
      expect(row?.n).toBe(0);
    }
    expect((await api.get(technician.token, `/v1/purchase-orders/${orderId}`)).body).toMatchObject({
      delivery: "AWAITING",
      rowVersion: 2,
    });
  });
});
