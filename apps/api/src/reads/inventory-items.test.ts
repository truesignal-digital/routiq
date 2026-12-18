import { randomUUID } from "node:crypto";
import type { InventoryItem, InventoryItemListResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

/**
 * `GET /v1/inventory-items` and `/:itemId` (#753): the part picker searches as
 * you type, by the start of the name or of a word, ignoring case and accents;
 * inactive parts only when asked; keyset pages by name; module and role gates.
 */
describe("inventory items reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let admin: Actor;
  let technician: Actor;
  let finance: Actor;
  let cashier: Actor;
  let driver: Actor;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    await setModule(ctx.db, workspaceId, "INVENTORY", true);

    for (const [name, unit] of [
      ["Filtre à huile", "PIECE"],
      ["Filtre à air", "PIECE"],
      ["Huile moteur 15W40", "LITRE"],
      ["Câble d'embrayage", "PIECE"],
      ["Profilé alu", "METRE"],
      ["Ampoule H4", "PAIR"],
    ] as const) {
      const id = randomUUID();
      ids[name] = id;
      await api.ok(admin.token, "create-inventory-item", { id, name, unit });
    }
    await api.ok(
      admin.token,
      "update-inventory-item",
      { itemId: ids["Ampoule H4"], name: "Ampoule H4", unit: "PAIR", categoryCode: null, minimumQuantity: null, active: false },
      { expectedVersion: 1 },
    );
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function search(query: string, token = technician.token): Promise<string[]> {
    const reply = await api.get(token, `/v1/inventory-items${query}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return (reply.body as InventoryItemListResponse).items.map((item) => item.name);
  }

  it("lists active parts by name, ignoring accents in the order", async () => {
    expect(await search("")).toEqual([
      "Câble d'embrayage",
      "Filtre à air",
      "Filtre à huile",
      "Huile moteur 15W40",
      "Profilé alu",
    ]);
  });

  it("finds parts by the start of their name or of a word, without case or accents", async () => {
    expect(await search("?q=fil")).toEqual(["Filtre à air", "Filtre à huile"]);
    expect(await search("?q=FIL")).toEqual(["Filtre à air", "Filtre à huile"]);
    expect(await search("?q=huile")).toEqual(["Filtre à huile", "Huile moteur 15W40"]);
    expect(await search("?q=cable")).toEqual(["Câble d'embrayage"]);
    expect(await search("?q=embr")).toEqual(["Câble d'embrayage"]);
    expect(await search(`?q=${encodeURIComponent("filtre à h")}`)).toEqual(["Filtre à huile"]);
    // "fil" inside "Profilé" is not the start of a word.
    expect(await search("?q=ilé")).toEqual([]);
    expect(await search("?q=%25")).toEqual([]);
  });

  it("leaves inactive parts out unless asked", async () => {
    expect(await search("?q=ampoule")).toEqual([]);
    expect(await search("?q=ampoule&includeInactive=true")).toEqual(["Ampoule H4"]);
  });

  it("pages with a keyset cursor and refuses a tampered one", async () => {
    const first = await api.get(technician.token, "/v1/inventory-items?limit=2");
    const page1 = first.body as InventoryItemListResponse;
    expect(page1.items.map((item) => item.name)).toEqual(["Câble d'embrayage", "Filtre à air"]);
    expect(page1.nextCursor).not.toBeNull();
    const second = await api.get(technician.token, `/v1/inventory-items?limit=2&cursor=${page1.nextCursor}`);
    expect((second.body as InventoryItemListResponse).items.map((item) => item.name)).toEqual([
      "Filtre à huile",
      "Huile moteur 15W40",
    ]);
    const bad = await api.get(technician.token, "/v1/inventory-items?cursor=nope");
    expect(bad.status).toBe(400);
  });

  it("returns one part, and 404 for one that does not exist", async () => {
    const reply = await api.get(finance.token, `/v1/inventory-items/${ids["Huile moteur 15W40"]}`);
    expect(reply.status).toBe(200);
    expect(reply.body as InventoryItem).toEqual({
      id: ids["Huile moteur 15W40"],
      name: "Huile moteur 15W40",
      unit: "LITRE",
      category: null,
      minimumQuantity: null,
      active: true,
      rowVersion: 1,
      // A part no store ever held has no balance anywhere (#758).
      onHand: [],
    });
    expect((await api.get(admin.token, `/v1/inventory-items/${randomUUID()}`)).status).toBe(404);
    expect((await api.get(admin.token, "/v1/inventory-items/not-a-uuid")).status).toBe(404);
  });

  it("refuses the counter and drivers", async () => {
    for (const actor of [cashier, driver]) {
      const reply = await api.get(actor.token, "/v1/inventory-items");
      expect(reply.status).toBe(403);
      expect(reply.body).toEqual({ error: { code: "ROLE_FORBIDDEN" } });
    }
  });

  it("never shows another workspace's parts", async () => {
    const foreign = await seedWorkspace(ctx.db);
    const foreignAdmin = await seedActor(ctx.db, { workspaceId: foreign.workspace.id, role: "ADMIN" });
    await setModule(ctx.db, foreign.workspace.id, "INVENTORY", true);
    const foreignId = randomUUID();
    await api.ok(foreignAdmin.token, "create-inventory-item", { id: foreignId, name: "Filtre étranger", unit: "PIECE" });
    expect(await search("?q=filtre")).toEqual(["Filtre à air", "Filtre à huile"]);
    expect((await api.get(admin.token, `/v1/inventory-items/${foreignId}`)).status).toBe(404);
  });

  it("answers MODULE_DISABLED while Stock is off", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    try {
      const reply = await api.get(admin.token, "/v1/inventory-items");
      expect(reply.status).toBe(403);
      expect(reply.body).toEqual({ error: { code: "MODULE_DISABLED", metadata: { module: "INVENTORY" } } });
    } finally {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
    }
  });
});
