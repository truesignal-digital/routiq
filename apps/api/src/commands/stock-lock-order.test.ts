import { randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { numberCounters, stockBuckets } from "../db/schema.js";
import { apiClient, seedActor, type Actor, type CommandReply } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * People of one branch working at the same moment. Two commands that take the
 * store, the month and the number in different orders block each other, and the
 * database fails one with a 500.
 */
describe("stock commands sent at the same moment", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let director: Actor;
  let technician: Actor;
  let assetId: string;
  let workspaceId: string;
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const { workspace } = await seedWorkspace(ctx.db);
    workspaceId = workspace.id;
    await setModule(ctx.db, workspace.id, "INVENTORY", true);
    director = await seedActor(ctx.db, { workspaceId: workspace.id, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId: workspace.id, role: "TECHNICIAN" });
    assetId = await seedAsset(ctx.app, director.token);
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function stocked(quantity: number, unitPriceMinor: number, movementId?: string): Promise<string> {
    const itemId = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: itemId, name: `Filtre ${itemId}`, unit: "PIECE" });
    await receive(director, itemId, quantity, unitPriceMinor, movementId);
    return itemId;
  }

  function receive(actor: Actor, itemId: string, quantity: number, unitPriceMinor: number, movementId: string = randomUUID()) {
    return api.send(actor.token, "receive-stock", {
      movementId,
      entryId: randomUUID(),
      itemId,
      branchCode: "DLA",
      quantity,
      unitPriceMinor,
      economicDate: today,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
  }

  function takeOut(itemId: string, quantity = 1) {
    return api.send(technician.token, "issue-stock", {
      movementId: randomUUID(), entryId: randomUUID(), itemId, quantity, economicDate: today, assetId,
    });
  }

  /** As many at a time as the API has connections, three times over. */
  async function allSucceed(pair: () => Array<Promise<CommandReply>>) {
    for (let round = 0; round < 3; round += 1) {
      const replies = await Promise.all(Array.from({ length: 5 }, pair).flat());
      expect(replies.filter(({ status }) => status !== 200).map(({ body }) => body.error)).toEqual([]);
    }
  }

  it("a receipt and a take-out of the same item both go through", async () => {
    const itemId = await stocked(100, 1_000);
    await allSucceed(() => [receive(director, itemId, 1, 1_200), takeOut(itemId)]);
  });

  it("a receipt whose invoice waits, over a shortfall, and another take-out both go through", async () => {
    // Each store owes 3 units; 1 unit above the workshop's band closes one of them at another price.
    const itemIds = await Promise.all(Array.from({ length: 15 }, () => stocked(1, 1_000)));
    await Promise.all(itemIds.map((itemId) => takeOut(itemId, 4)));
    const others = await Promise.all(Array.from({ length: 5 }, () => stocked(100, 1_000)));
    let next = 0;
    await allSucceed(() => [receive(technician, itemIds[next]!, 1, 150_000), takeOut(others[next++ % 5]!)]);
  });

  it.each([
    ["a receipt", (itemId: string) => receive(director, itemId, 1, 1_200)],
    [
      "a cancelled receipt",
      (_itemId: string, receiptMovementId: string) =>
        api.send(director.token, "reverse-stock-receipt", {
          receiptMovementId, reversalMovementId: randomUUID(), reversalEntryId: randomUUID(), reasonCode: "ENTERED_TWICE",
        }),
    ],
  ])("%s waits for the item in the store before it draws a number", async (_what, send) => {
    const movementId = randomUUID();
    const itemId = await stocked(1, 1_000, movementId);
    const { sending, free } = await ctx.db.transaction(async (tx) => {
      await tx.select().from(stockBuckets).where(eq(stockBuckets.itemId, itemId)).for("update");
      const sending = send(itemId, movementId);
      await expect
        .poll(async () => {
          const blocked = await tx.execute(
            sql`select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))`,
          );
          return blocked.rows.length;
        })
        .toBe(1);
      const free = await tx
        .select({ scope: numberCounters.scope })
        .from(numberCounters)
        .where(and(eq(numberCounters.workspaceId, workspaceId), like(numberCounters.scope, "ENTRY:%")))
        .for("update", { skipLocked: true });
      return { sending: [sending], free };
    });
    expect(free).toHaveLength(1);
    expect((await sending[0]!).status).toBe(200);
  });
});
