import { randomUUID } from "node:crypto";
import type {
  StockLevelListResponse,
  StockMovementListResponse,
  TransferOrderDetail,
  TransferOrderListResponse,
} from "@routiq/contracts";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  branches,
  categories,
  financialEntries,
  financialPostings,
  numberCounters,
  postingPeriods,
  stockBuckets,
  stockLocations,
  stockMovements,
  transferConfirmations,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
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
  let assetId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    ({ workspaceId, douala, yaounde } = await company());
    const [garoua] = await ctx.db.insert(branches).values({ workspaceId, code: "GAR", name: "Garoua" }).returning();
    const seat = (role: "ADMIN" | "TECHNICIAN", branchId: string) =>
      seedActor(ctx.db, { workspaceId, role, branchIds: [branchId] });
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    doualaAdmin = await seat("ADMIN", douala);
    doualaTechnician = await seat("TECHNICIAN", douala);
    yaoundeAdmin = await seat("ADMIN", yaounde);
    yaoundeTechnician = await seat("TECHNICIAN", yaounde);
    garouaAdmin = await seat("ADMIN", garoua!.id);
    assetId = await seedAsset(ctx.app, director.token, { assetCode: "LT-TR" });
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

  async function receive(itemId: string, quantity: number, unitPriceMinor: number, by = director, branchCode = "DLA"): Promise<void> {
    await api.ok(by.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      branchCode,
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

  /**
   * The counters nobody holds while a command waits for a row that `hold`
   * locked. One missing from the answer was drawn before that wait.
   */
  async function countersFreeWhileWaiting(
    hold: (tx: Parameters<Parameters<typeof ctx.db.transaction>[0]>[0]) => Promise<unknown>,
    send: () => Promise<unknown>,
  ): Promise<string[]> {
    let sending: Promise<unknown> | undefined;
    const free = await ctx.db
      .transaction(async (tx) => {
        await hold(tx);
        sending = send();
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
          .where(eq(numberCounters.workspaceId, workspaceId))
          .for("update", { skipLocked: true });
        return counters.map(({ scope }) => scope);
      })
      .finally(() => sending);
    return free;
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

  async function refusal(actor: Actor, name: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    const reply = await api.send(actor.token, name, payload, extra);
    return { status: reply.status, error: (reply.body as { error?: { code: string; metadata?: unknown } }).error };
  }

  const refusedWith = (status: number, code: string, metadata?: unknown) => ({
    status,
    error: expect.objectContaining(metadata === undefined ? { code } : { code, metadata }),
  });

  it("waits for a second person whichever end asks, a Director included, and refuses a third branch", async () => {
    const itemId = await stocked(4, 1_000);
    await submitted(itemId, 1, doualaTechnician);
    await submitted(itemId, 1, yaoundeTechnician);
    await submitted(itemId, 1, director);
    expect(await refusal(garouaAdmin, "submit-transfer-order", request(itemId, 1))).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await movementCount(itemId)).toBe(1);
  });

  it("is decided by the source branch, and never by whoever asked", async () => {
    const itemId = await stocked(4, 1_000);
    const { transferId } = await submitted(itemId, 1, doualaAdmin);
    const at = { expectedVersion: 1 };
    expect(await refusal(yaoundeAdmin, "approve-transfer-order", { transferId }, at)).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await refusal(doualaTechnician, "approve-transfer-order", { transferId }, at)).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await refusal(doualaAdmin, "approve-transfer-order", { transferId }, at)).toEqual(
      refusedWith(403, "MAKER_CANNOT_APPROVE"),
    );
    await api.ok(director.token, "reject-transfer-order", { transferId, reason: "On en a besoin" }, at);
    expect(await detail(doualaAdmin, transferId)).toMatchObject({
      status: "REJECTED",
      decision: { approved: false, note: "On en a besoin", by: { principalId: director.principalId } },
    });
    expect((await refusal(director, "approve-transfer-order", { transferId }, { expectedVersion: 2 })).error?.code).toBe(
      "INVALID_STATE_TRANSITION",
    );
  });

  it("finds a transfer by its number, with or without the prefix, or by a branch's name", async () => {
    const { transferId } = await submitted(await stocked(2, 1_000), 1);
    const { transferNumber } = await detail(doualaAdmin, transferId);
    const found = async (actor: Actor, search: string) => {
      const reply = await api.get(actor.token, `/v1/transfer-orders?limit=100&search=${encodeURIComponent(search)}`);
      return (reply.body as TransferOrderListResponse).items.map(({ id }) => id);
    };
    const padded = String(transferNumber).padStart(4, "0");
    for (const search of [String(transferNumber), `BT-${padded}`, `to-${padded}`]) {
      expect(await found(director, search), search).toEqual([transferId]);
    }
    expect(await found(director, "yaound")).toContain(transferId);
    expect(await found(director, "Garoua")).toEqual([]);
    expect(await found(garouaAdmin, String(transferNumber))).toEqual([]);
  });

  it("shows source figures only to the source branch, value only to value roles, and nothing to a third branch", async () => {
    const { transferId } = await sent(3, 1_000);
    expect((await detail(doualaAdmin, transferId)).lines[0]).toMatchObject({ sourceOnHand: 0, carriedValueMinor: 3_000 });
    expect((await detail(finance, transferId)).lines[0]).toMatchObject({ sourceOnHand: 0, carriedValueMinor: 3_000 });
    expect((await detail(doualaTechnician, transferId)).lines[0]).toMatchObject({ sourceOnHand: 0, carriedValueMinor: null });
    expect((await detail(yaoundeAdmin, transferId)).lines[0]).toMatchObject({ sourceOnHand: null, carriedValueMinor: null });
    expect((await api.get(garouaAdmin.token, `/v1/transfer-orders/${transferId}`)).status).toBe(404);

    const list = async (actor: Actor) =>
      (await api.get(actor.token, "/v1/transfer-orders?status=IN_TRANSIT&limit=100")).body as TransferOrderListResponse;
    const row = (await list(yaoundeTechnician)).items.find((item) => item.id === transferId);
    expect(row).toMatchObject({
      status: "IN_TRANSIT",
      source: { branch: { code: "DLA" } },
      destination: { branch: { code: "YDE" } },
      lineCount: 1,
      requestedUnits: 3,
      inTransitUnits: 3,
      dispatchedUnits: 3,
    });
    const garoua = await list(garouaAdmin);
    expect(garoua.items).toEqual([]);
    // Another branch's transfers stay hidden; its name does not, so it can be asked for stock.
    const heldBy = ({ companyBranches }: TransferOrderListResponse) =>
      Object.fromEntries(companyBranches.map(({ code, held }) => [code, held]));
    expect(heldBy(garoua)).toEqual({ DLA: false, GAR: true, YDE: false });
    expect(heldBy(await list(director))).toEqual({ DLA: true, GAR: true, YDE: true });
  });

  it("is called off before anything left, by the requester or a manager of the source branch", async () => {
    const itemId = await stocked(4, 1_000);
    const mine = await submitted(itemId, 1);
    const cancel = (transfer: Transfer) => ({ transferId: transfer.transferId, reason: "Plus besoin" });
    expect(await refusal(yaoundeAdmin, "cancel-transfer-order", cancel(mine), { expectedVersion: 1 })).toEqual(
      refusedWith(403, "TRANSFER_NOT_REQUESTER"),
    );
    await api.ok(yaoundeTechnician.token, "cancel-transfer-order", cancel(mine), { expectedVersion: 1 });
    expect(await detail(yaoundeAdmin, mine.transferId)).toMatchObject({
      status: "CANCELLED",
      cancellation: { reason: "Plus besoin", by: { principalId: yaoundeTechnician.principalId } },
    });

    const agreed = await approved(itemId, 1);
    await api.ok(doualaAdmin.token, "cancel-transfer-order", cancel(agreed), { expectedVersion: 2 });
    expect((await refusal(doualaTechnician, "dispatch-transfer", moved(agreed, 1))).error?.code).toBe("INVALID_STATE_TRANSITION");

    const gone = await approved(itemId, 1);
    await api.ok(doualaTechnician.token, "dispatch-transfer", moved(gone, 1));
    expect((await refusal(doualaAdmin, "cancel-transfer-order", cancel(gone), { expectedVersion: 3 })).error?.code).toBe(
      "INVALID_STATE_TRANSITION",
    );
  });

  const short = (itemId: string, requested: number, available: number) =>
    refusedWith(409, "TRANSFER_OVER_AVAILABLE", { itemId, requested, available });

  it("refuses a request for more than the source store can give, and writes nothing", async () => {
    const itemId = await stocked(6, 1_000);
    const tooMany = request(itemId, 10);
    expect(await refusal(yaoundeTechnician, "submit-transfer-order", tooMany)).toEqual(short(itemId, 10, 6));
    expect((await api.get(director.token, `/v1/transfer-orders/${tooMany.transferId}`)).status).toBe(404);
    const never = await stocked(0, 0);
    expect(await refusal(yaoundeTechnician, "submit-transfer-order", request(never, 1))).toEqual(short(never, 1, 0));
    // Yaoundé's store has none of it, whatever Douala holds.
    const wrongWay = request(itemId, 1, { sourceBranchCode: "YDE", destinationBranchCode: "DLA" });
    expect(await refusal(yaoundeTechnician, "submit-transfer-order", wrongWay)).toEqual(short(itemId, 1, 0));
    await submitted(itemId, 6);
  });

  it("holds the units of a waiting transfer until it is rejected, cancelled or dispatched", async () => {
    const itemId = await stocked(10, 1_000);
    const first = await submitted(itemId, 6);
    expect(await refusal(doualaTechnician, "submit-transfer-order", request(itemId, 5))).toEqual(short(itemId, 5, 4));
    const second = await submitted(itemId, 4);
    expect(await refusal(director, "submit-transfer-order", request(itemId, 1))).toEqual(short(itemId, 1, 0));
    expect(await bucket(itemId, douala)).toEqual({ quantity: 10, value: 10_000 });

    const at = { expectedVersion: 1 };
    await api.ok(doualaAdmin.token, "reject-transfer-order", { transferId: first.transferId, reason: "Non" }, at);
    const third = await submitted(itemId, 6);
    await api.ok(yaoundeTechnician.token, "cancel-transfer-order", { transferId: third.transferId, reason: "Non" }, at);
    await api.ok(doualaAdmin.token, "approve-transfer-order", { transferId: second.transferId }, at);
    expect(await refusal(director, "submit-transfer-order", request(itemId, 7))).toEqual(short(itemId, 7, 6));
    await api.ok(doualaTechnician.token, "dispatch-transfer", moved(second, 3));
    // 7 are left in the store, and the unit the storekeeper kept is held by nobody.
    expect(await refusal(director, "submit-transfer-order", request(itemId, 8))).toEqual(short(itemId, 8, 7));
    await submitted(itemId, 7);
  });

  it("gives the same units to one of two transfers asked for at the same moment", async () => {
    const itemId = await stocked(5, 1_000);
    const replies = await Promise.all(
      [doualaTechnician, yaoundeTechnician, director].map((actor) =>
        refusal(actor, "submit-transfer-order", request(itemId, 3)),
      ),
    );
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    expect(replies.filter((reply) => reply.status !== 200)).toEqual([short(itemId, 3, 2), short(itemId, 3, 2)]);
  });

  /** The workshop fits `quantity` units on a truck, held by a transfer or not. */
  async function use(itemId: string, quantity: number): Promise<void> {
    await api.ok(doualaTechnician.token, "issue-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId,
      quantity,
      economicDate: TODAY,
      assetId,
    });
  }

  it("checks the store again when the transfer is approved, first asked first", async () => {
    const itemId = await stocked(10, 1_000);
    const first = await submitted(itemId, 6);
    const second = await submitted(itemId, 4);
    await use(itemId, 3);
    const approve = (transfer: Transfer) =>
      refusal(doualaAdmin, "approve-transfer-order", { transferId: transfer.transferId }, { expectedVersion: 1 });
    expect((await detail(doualaAdmin, second.transferId)).lines[0]).toMatchObject({ sourceOnHand: 7, sourceAvailable: 1 });
    expect(await approve(second)).toEqual(short(itemId, 4, 1));
    expect((await detail(doualaAdmin, first.transferId)).lines[0]).toMatchObject({ sourceOnHand: 7, sourceAvailable: 7 });
    expect((await approve(first)).status).toBe(200);
    expect(await approve(second)).toEqual(short(itemId, 4, 1));
    await receive(itemId, 3, 1_000);
    expect((await approve(second)).status).toBe(200);
    expect(await detail(doualaAdmin, second.transferId)).toMatchObject({ status: "APPROVED" });
  });

  it("refuses to dispatch more than was approved or than the store holds, and moves nothing", async () => {
    const itemId = await stocked(12, 1_000);
    const transfer = await approved(itemId, 10);
    const over = (loaded: number, onHand: number) =>
      refusedWith(409, "TRANSFER_DISPATCH_OVER_LIMIT", { itemId, loaded, approved: 10, onHand });
    expect(await refusal(yaoundeAdmin, "dispatch-transfer", moved(transfer, 10))).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await refusal(doualaTechnician, "dispatch-transfer", moved(transfer, 11))).toEqual(over(11, 12));
    await use(itemId, 6);
    expect(await refusal(doualaTechnician, "dispatch-transfer", moved(transfer, 10))).toEqual(over(10, 6));
    expect(await bucket(itemId, douala)).toEqual({ quantity: 6, value: 6_000 });
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({
      status: "APPROVED",
      dispatch: null,
      dispatchedUnits: null,
    });
  });

  it("refuses the whole dispatch when one of its items is short", async () => {
    const plenty = await stocked(5, 1_000);
    const scarce = await stocked(5, 1_000);
    const payload = request(plenty, 5, {
      lines: [plenty, scarce].map((itemId) => ({ lineKey: randomUUID(), itemId, quantity: 5 })),
    });
    const { transferId } = payload;
    await api.ok(yaoundeTechnician.token, "submit-transfer-order", payload);
    await api.ok(doualaAdmin.token, "approve-transfer-order", { transferId }, { expectedVersion: 1 });
    await use(scarce, 1);
    const load = (quantities: readonly number[]) => ({
      transferId,
      economicDate: TODAY,
      lines: payload.lines.map(({ lineKey }, index) => ({ lineKey, movementId: randomUUID(), quantity: quantities[index] })),
    });
    expect((await refusal(doualaTechnician, "dispatch-transfer", load([5, 5]))).error?.code).toBe("TRANSFER_DISPATCH_OVER_LIMIT");
    expect(await bucket(plenty, douala)).toEqual({ quantity: 5, value: 5_000 });
    await api.ok(doualaTechnician.token, "dispatch-transfer", load([5, 4]));
    expect(await detail(yaoundeAdmin, transferId)).toMatchObject({ requestedUnits: 10, dispatchedUnits: 9, inTransitUnits: 9 });
  });

  it("sends fewer than approved when the storekeeper chooses to, once, and says so on the finished transfer", async () => {
    const itemId = await stocked(10, 1_000);
    const transfer = await approved(itemId, 10);
    expect(await api.ok(doualaTechnician.token, "dispatch-transfer", moved(transfer, 6))).toMatchObject({ warnings: [] });
    expect(await bucket(itemId, douala)).toEqual({ quantity: 4, value: 4_000 });
    expect((await refusal(doualaAdmin, "dispatch-transfer", moved(transfer, 4))).error?.code).toBe("INVALID_STATE_TRANSITION");
    await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrival(transfer, 6));
    expect(await detail(yaoundeAdmin, transfer.transferId)).toMatchObject({
      status: "COMPLETE",
      requestedUnits: 10,
      dispatchedUnits: 6,
      dispatch: { lines: [{ quantity: 6, excessQuantity: 0 }] },
      lines: [{ requestedQuantity: 10, dispatchedQuantity: 6, sourceAvailable: null }],
    });
  });

  it("refuses to dispatch a transfer nobody approved", async () => {
    const waiting = await submitted(await stocked(2, 1_000), 2);
    expect((await refusal(doualaTechnician, "dispatch-transfer", moved(waiting, 2))).error?.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("is confirmed by the destination and not by whoever sent it; the last units take the remainder", async () => {
    const itemId = await stocked(2, 100);
    await receive(itemId, 1, 101);
    const transfer = await approved(itemId, 3);
    await api.ok(director.token, "dispatch-transfer", moved(transfer, 3));
    expect(await refusal(doualaAdmin, "confirm-transfer-arrival", arrival(transfer, 3))).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await refusal(director, "confirm-transfer-arrival", arrival(transfer, 3))).toEqual(
      refusedWith(403, "MAKER_CANNOT_APPROVE"),
    );
    for (let unit = 0; unit < 2; unit += 1) {
      await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrival(transfer, 1));
    }
    const last = arrival(transfer, 4);
    expect(await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", last)).toMatchObject({
      recordStatus: "COMPLETE",
      warnings: ["TRANSFER_ARRIVAL_OVER_DISPATCH"],
    });
    expect(await bucket(itemId, yaounde)).toEqual({ quantity: 3, value: 301 });
    const { confirmations } = await detail(yaoundeAdmin, transfer.transferId);
    expect(confirmations).toHaveLength(3);
    expect(confirmations[0]).toMatchObject({ id: last.confirmationId, lines: [{ quantity: 1, excessQuantity: 3 }] });
  });

  it("waits for the destination's items before it holds any number, as an issue does, so the two cannot deadlock", async () => {
    const itemIds = [await stocked(3, 1_000), await stocked(3, 1_000)];
    const payload = request(itemIds[0]!, 3, {
      lines: itemIds.map((itemId) => ({ lineKey: randomUUID(), itemId, quantity: 3 })),
    });
    const { transferId } = payload;
    const units = (quantity: number) => ({
      transferId,
      economicDate: TODAY,
      lines: payload.lines.map(({ lineKey }) => ({ lineKey, movementId: randomUUID(), quantity })),
    });
    const arriving = () => ({
      ...units(1),
      confirmationId: randomUUID(),
      sourceEntryId: randomUUID(),
      destinationEntryId: randomUUID(),
    });
    await api.ok(yaoundeTechnician.token, "submit-transfer-order", payload);
    await api.ok(doualaAdmin.token, "approve-transfer-order", { transferId }, { expectedVersion: 1 });
    await api.ok(doualaTechnician.token, "dispatch-transfer", units(3));
    // The first arrival makes the numbers this test watches.
    await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arriving());
    for (const held of itemIds) {
      let confirming: Promise<unknown> | undefined;
      await ctx.db.transaction(async (tx) => {
        await tx.select().from(stockBuckets).where(eq(stockBuckets.itemId, held)).for("update");
        confirming = api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arriving());
        await expect
          .poll(async () => {
            const blocked = await tx.execute(
              sql`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`,
            );
            return blocked.rows.length;
          })
          .toBe(1);
        const counters = () =>
          tx
            .select({ scope: numberCounters.scope })
            .from(numberCounters)
            .where(eq(numberCounters.workspaceId, workspaceId))
            .orderBy(numberCounters.scope);
        const all = await counters();
        expect(await counters().for("update", { skipLocked: true })).toEqual(all);
      }).finally(() => confirming);
    }
    for (const itemId of itemIds) expect(await bucket(itemId, yaounde)).toEqual({ quantity: 3, value: 3_000 });
  });

  it("answers a retried dispatch and arrival without moving anything twice", async () => {
    const itemId = await stocked(5, 1_000);
    const transfer = await approved(itemId, 5);
    const out = moved(transfer, 5);
    const outKey = { idempotencyKey: randomUUID() };
    await api.ok(doualaTechnician.token, "dispatch-transfer", out, outKey);
    await api.ok(doualaTechnician.token, "dispatch-transfer", out, outKey);
    const arrived = arrival(transfer, 3);
    const inKey = { idempotencyKey: randomUUID() };
    const first = await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrived, inKey);
    const again = await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrived, inKey);
    expect(again).toMatchObject({ recordId: first.recordId });
    expect(await movementCount(itemId)).toBe(3);
    const confirmations = await ctx.db
      .select()
      .from(transferConfirmations)
      .where(eq(transferConfirmations.transferId, transfer.transferId));
    expect(confirmations).toHaveLength(1);
  });

  it("waits for every item in the store before it draws a number, as an issue does, so the two cannot deadlock", async () => {
    const items = [await stocked(3, 1_000), await stocked(3, 1_000)];
    const ready = async () => {
      const payload = request(items[0]!, 1, { lines: items.map((itemId) => ({ lineKey: randomUUID(), itemId, quantity: 1 })) });
      await api.ok(yaoundeTechnician.token, "submit-transfer-order", payload);
      await api.ok(doualaAdmin.token, "approve-transfer-order", { transferId: payload.transferId }, { expectedVersion: 1 });
      const lines = () => payload.lines.map(({ lineKey }) => ({ lineKey, movementId: randomUUID(), quantity: 1 }));
      return {
        dispatch: () =>
          api.ok(doualaTechnician.token, "dispatch-transfer", {
            transferId: payload.transferId,
            economicDate: TODAY,
            lines: lines(),
          }),
        confirm: () =>
          api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", {
            transferId: payload.transferId,
            economicDate: TODAY,
            lines: lines(),
            confirmationId: randomUUID(),
            sourceEntryId: randomUUID(),
            destinationEntryId: randomUUID(),
          }),
      };
    };
    const year = TODAY.slice(0, 4);
    const numbers = ["STOCK_MOVEMENT", `ENTRY:${douala}:${year}`, `ENTRY:${yaounde}:${year}`];
    const first = await ready();
    await first.dispatch();
    await first.confirm();
    for (const held of items) {
      const hold = (tx: Parameters<Parameters<typeof countersFreeWhileWaiting>[0]>[0]) =>
        tx.select().from(stockBuckets).where(eq(stockBuckets.itemId, held)).for("update");
      const transfer = await ready();
      expect(await countersFreeWhileWaiting(hold, transfer.dispatch)).toEqual(expect.arrayContaining(numbers));
      expect(await countersFreeWhileWaiting(hold, transfer.confirm)).toEqual(expect.arrayContaining(numbers));
    }
    for (const itemId of items) expect(await bucket(itemId, yaounde)).toEqual({ quantity: 3, value: 3_000 });
  });

  it("takes the two branches' entry numbers in one order, whichever way the goods go", async () => {
    const west = await sent(1, 1_000);
    const itemId = await stocked(0, 0);
    await receive(itemId, 1, 1_000, director, "YDE");
    const back = request(itemId, 1, { sourceBranchCode: "YDE", destinationBranchCode: "DLA" });
    const east = { transferId: back.transferId, lineKey: back.lines[0]!.lineKey, itemId };
    await api.ok(doualaTechnician.token, "submit-transfer-order", back);
    await api.ok(yaoundeAdmin.token, "approve-transfer-order", { transferId: east.transferId }, { expectedVersion: 1 });
    await api.ok(yaoundeTechnician.token, "dispatch-transfer", moved(east, 1));

    const year = TODAY.slice(0, 4);
    const [lower, higher] = [douala, yaounde].sort().map((branchId) => `ENTRY:${branchId}:${year}`);
    for (const [transfer, counter] of [[west, yaoundeTechnician], [east, doualaTechnician]] as const) {
      const payload = arrival(transfer, 1);
      let outcome: unknown;
      const free = await countersFreeWhileWaiting(
        (tx) =>
          tx
            .select()
            .from(numberCounters)
            .where(and(eq(numberCounters.workspaceId, workspaceId), eq(numberCounters.scope, lower!)))
            .for("update"),
        async () => {
          outcome = await api.ok(counter.token, "confirm-transfer-arrival", payload);
        },
      );
      expect(free).toContain(higher);
      expect(outcome).toMatchObject({ children: [{ id: payload.sourceEntryId }, { id: payload.destinationEntryId }] });
    }
  });

  it("holds every unit either in a store or on the way, never in both, until it is lost", async () => {
    const itemId = await stocked(10, 150_000);
    const transfer = await approved(itemId, 6);
    const company = async () => {
      const levels = await api.get(director.token, `/v1/stock/levels?q=${itemId}`);
      const { items: [held] } = levels.body as StockLevelListResponse;
      const [line] = (await detail(director, transfer.transferId)).lines;
      return { inStores: held?.quantity, valueInStores: held?.valueMinor, onTheWay: line?.inTransitQuantity };
    };
    expect(await company()).toEqual({ inStores: 10, valueInStores: 1_500_000, onTheWay: 0 });
    await api.ok(doualaTechnician.token, "dispatch-transfer", moved(transfer, 6));
    expect(await company()).toEqual({ inStores: 4, valueInStores: 600_000, onTheWay: 6 });
    await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrival(transfer, 4));
    expect(await company()).toEqual({ inStores: 8, valueInStores: 1_200_000, onTheWay: 2 });
    await api.ok(doualaAdmin.token, "settle-transfer-discrepancy", settlement(transfer, "BACK_AT_SOURCE", 1));
    expect(await company()).toEqual({ inStores: 9, valueInStores: 1_350_000, onTheWay: 1 });
    await api.ok(doualaAdmin.token, "settle-transfer-discrepancy", settlement(transfer, "LOST", 1));
    expect(await company()).toEqual({ inStores: 9, valueInStores: 1_350_000, onTheWay: 0 });
  });

  it("writes lost units off on the source branch, by somebody who handled neither end", async () => {
    const transfer = await sent(10, 150_000);
    await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrival(transfer, 9));
    const lost = settlement(transfer, "LOST", 1);
    expect(await refusal(yaoundeAdmin, "settle-transfer-discrepancy", lost)).toEqual(refusedWith(403, "ROLE_FORBIDDEN"));
    expect(await refusal(doualaAdmin, "settle-transfer-discrepancy", settlement(transfer, "LOST", 2))).toEqual(
      refusedWith(409, "TRANSFER_SETTLEMENT_OVER_TRANSIT", { inTransit: 1 }),
    );
    const before = await movementCount(transfer.itemId);
    expect(await api.ok(doualaAdmin.token, "settle-transfer-discrepancy", lost)).toMatchObject({ recordStatus: "COMPLETE" });
    expect(await movementCount(transfer.itemId)).toBe(before);
    expect(await postings(lost.entryId)).toEqual({
      branchId: douala,
      kind: "ALLOCATION",
      status: "POSTED",
      lines: { STOCK_ADJUSTMENT: 150_000, STOCK_PURCHASE: -150_000 },
    });
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({
      status: "COMPLETE",
      settlements: [{ id: lost.settlementId, outcome: "LOST", quantity: 1 }],
      lines: [{ confirmedQuantity: 9, settledQuantity: 1, inTransitQuantity: 0 }],
    });
  });

  it("refuses a settlement by whoever dispatched or confirmed", async () => {
    const itemId = await stocked(3, 1_000);
    const transfer = await approved(itemId, 3);
    await api.ok(doualaAdmin.token, "dispatch-transfer", moved(transfer, 3));
    await api.ok(director.token, "confirm-transfer-arrival", arrival(transfer, 2));
    for (const actor of [doualaAdmin, director]) {
      expect(await refusal(actor, "settle-transfer-discrepancy", settlement(transfer, "DAMAGED", 1))).toEqual(
        refusedWith(403, "TRANSFER_SETTLER_TOOK_PART"),
      );
    }
  });

  it("puts units found again back in the source store at their value, without a Money entry", async () => {
    const transfer = await sent(4, 2_500);
    await api.ok(yaoundeTechnician.token, "confirm-transfer-arrival", arrival(transfer, 3));
    const back = settlement(transfer, "BACK_AT_SOURCE", 1);
    expect(await api.ok(doualaAdmin.token, "settle-transfer-discrepancy", back)).toMatchObject({ recordStatus: "COMPLETE" });
    expect(await bucket(transfer.itemId, douala)).toEqual({ quantity: 1, value: 2_500 });
    expect(await bucket(transfer.itemId, yaounde)).toEqual({ quantity: 3, value: 7_500 });
    expect((await postings(back.entryId)).lines).toEqual({});
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({
      lines: [{ confirmedQuantity: 3, settledQuantity: 1, inTransitQuantity: 0 }],
    });
  });

  // Last: it locks the company's current month.
  it("refuses an arrival in a locked month, and writes nothing", async () => {
    const transfer = await sent(2, 1_000);
    const periodCode = TODAY.slice(0, 7);
    const [current] = await ctx.db
      .select({ rowVersion: postingPeriods.rowVersion })
      .from(postingPeriods)
      .where(and(eq(postingPeriods.workspaceId, workspaceId), eq(postingPeriods.periodCode, periodCode)));
    await api.ok(finance.token, "lock-period", { periodCode }, current === undefined ? {} : { expectedVersion: current.rowVersion });
    expect((await refusal(yaoundeTechnician, "confirm-transfer-arrival", arrival(transfer, 2))).error?.code).toBe("PERIOD_LOCKED");
    expect(await bucket(transfer.itemId, yaounde)).toBeNull();
    expect(await detail(doualaAdmin, transfer.transferId)).toMatchObject({ inTransitUnits: 2, confirmations: [] });
  });
});
