import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const TODAY = new Date().toISOString().slice(0, 10);

/** How many units of one item a new transfer could take from a branch, asked by somebody of any branch. */
describe("transfer availability", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let yaoundeTechnician: Actor;
  let tyre: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await ctx.db
      .insert(branches)
      .values([
        { workspaceId, code: "YDE", name: "Yaoundé" },
        { workspaceId, code: "KRI", name: "Kribi", active: false },
      ])
      .returning({ id: branches.id });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    yaoundeTechnician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [yaounde!.id] });
    tyre = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: tyre, name: "Pneu 315/80 R22.5", unit: "PIECE" });
    await api.ok(director.token, "receive-stock", {
      movementId: randomUUID(),
      entryId: randomUUID(),
      itemId: tyre,
      branchCode: "DLA",
      quantity: 6,
      unitPriceMinor: 150_000,
      economicDate: TODAY,
      supplierName: "Garage Akwa",
      paymentMethod: "CASH",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  const ask = (actor: Actor, sourceBranchCode: string, itemId: string) =>
    api.get(actor.token, `/v1/transfer-orders/availability?${new URLSearchParams({ sourceBranchCode, itemId }).toString()}`);

  it("tells another branch the number of one item, and nothing else about the store", async () => {
    expect(await ask(yaoundeTechnician, "DLA", tyre)).toMatchObject({ status: 200, body: { available: 6 } });
    expect(Object.keys((await ask(yaoundeTechnician, "DLA", tyre)).body as object)).toEqual(["available"]);
  });

  it("leaves out the units another transfer holds, and gives them back when it is cancelled", async () => {
    const transferId = randomUUID();
    await api.ok(director.token, "submit-transfer-order", {
      transferId,
      sourceBranchCode: "DLA",
      destinationBranchCode: "YDE",
      lines: [{ lineKey: randomUUID(), itemId: tyre, quantity: 4 }],
    });
    expect((await ask(yaoundeTechnician, "DLA", tyre)).body).toEqual({ available: 2 });
    await api.ok(director.token, "cancel-transfer-order", { transferId, reason: "Plus besoin" }, { expectedVersion: 1 });
    expect((await ask(yaoundeTechnician, "DLA", tyre)).body).toEqual({ available: 6 });
  });

  it("answers 0 for a branch that never had a store, or an item it never held", async () => {
    await ctx.db.insert(branches).values({ workspaceId, code: "GAR", name: "Garoua" });
    expect((await ask(director, "GAR", tyre)).body).toEqual({ available: 0 });
    const never = randomUUID();
    await api.ok(director.token, "create-inventory-item", { id: never, name: "Batterie 12 V", unit: "PIECE" });
    expect((await ask(director, "DLA", never)).body).toEqual({ available: 0 });
  });

  it("does not answer for a closed or unknown branch, an unknown item, or somebody who cannot ask for a transfer", async () => {
    expect((await ask(director, "KRI", tyre)).status).toBe(404);
    expect((await ask(director, "NOPE", tyre)).status).toBe(404);
    expect((await ask(director, "DLA", randomUUID())).status).toBe(404);
    expect((await ask(director, "DLA", "tyre")).status).toBe(400);
    expect((await ask(finance, "DLA", tyre)).status).toBe(403);
  });
});
