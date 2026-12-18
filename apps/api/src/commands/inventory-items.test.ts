import { randomUUID } from "node:crypto";
import type { CommandEnvelope } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, inventoryItems, stockLocations } from "../db/schema.js";
import { inWorkspace } from "../db/tenant.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import type { CommandContext } from "./dispatcher.js";
import { DEFAULT_STOCK_LOCATION_NAME, ensureDefaultStockLocation } from "./stock-locations.js";

/**
 * Slice 2 of the Stock spec (#753): a part is created by name and unit, two
 * parts never share a name (case, accents and spaces aside), Direction and the
 * Administrateur edit it, and the whole module answers MODULE_DISABLED while
 * the vendor has not turned Stock on.
 */
describe("create-inventory-item and update-inventory-item", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let branchId: string;
  let director: Actor;
  let admin: Actor;
  let technician: Actor;
  let finance: Actor;
  let driver: Actor;
  let partCategoryId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    branchId = seeded.branch.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });

    partCategoryId = randomUUID();
    await api.ok(director.token, "create-category", {
      id: partCategoryId,
      kind: "PART_CATEGORY",
      code: "FILTERS",
      labelFr: "Filtres",
      labelEn: "Filters",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  const create = (token: string, payload: Record<string, unknown>, envelope: Record<string, unknown> = {}) =>
    api.send(token, "create-inventory-item", { id: randomUUID(), unit: "PIECE", ...payload }, envelope);

  async function item(id: string) {
    const [row] = await ctx.db.select().from(inventoryItems).where(eq(inventoryItems.id, id));
    if (!row) throw new Error(`no part ${id}`);
    return row;
  }

  describe("with Stock off", () => {
    it("refuses every role MODULE_DISABLED", async () => {
      const reply = await create(director.token, { name: "Filtre à air" });
      expect(reply.status).toBe(403);
      expect(reply.body.error).toEqual({ code: "MODULE_DISABLED", metadata: { module: "INVENTORY" } });
    });
  });

  describe("with Stock on", () => {
    beforeAll(async () => {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
    });

    it("lets a technician create a part, with its trimmed name, unit and provenance", async () => {
      const id = randomUUID();
      const reply = await create(technician.token, { id, name: "  Filtre à huile ", unit: "PIECE", minimumQuantity: 4 });
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(reply.body.recordId).toBe(id);

      const row = await item(id);
      expect(row).toMatchObject({
        name: "Filtre à huile",
        nameKey: "filtre a huile",
        unit: "PIECE",
        minimumQuantity: 4,
        categoryId: null,
        active: true,
        rowVersion: 1,
        createdByCommandId: reply.body.commandId,
      });
      const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, id));
      expect(event?.eventType).toBe("inventory_item.created");
    });

    it("refuses a second part with the same name, whatever its case, accents and spaces", async () => {
      for (const name of ["Filtre à huile", "FILTRE A HUILE", "  filtre   à huile"]) {
        const reply = await create(admin.token, { name });
        expect(reply.status, name).toBe(409);
        expect(reply.body.error?.code, name).toBe("INVENTORY_ITEM_NAME_TAKEN");
      }
    });

    it("maps the unique index to the same code when the pre-check is raced", async () => {
      // Plant a row the pre-check cannot see by name, then collide on the key.
      const first = randomUUID();
      await api.ok(admin.token, "create-inventory-item", { id: first, name: "Plaquettes de frein", unit: "SET" });
      await ctx.db.update(inventoryItems).set({ nameKey: "plaquettes de frein avant" }).where(eq(inventoryItems.id, first));
      const reply = await create(admin.token, { name: "Plaquettes de frein avant" });
      expect(reply.status).toBe(409);
      expect(reply.body.error?.code).toBe("INVENTORY_ITEM_NAME_TAKEN");
    });

    it("takes a part category by code, and refuses another kind's code or an unknown one", async () => {
      const id = randomUUID();
      await api.ok(admin.token, "create-inventory-item", { id, name: "Filtre à gasoil", unit: "PIECE", categoryCode: "FILTERS" });
      expect((await item(id)).categoryId).toBe(partCategoryId);

      // FUEL is an expense category of the starter pack, not a part category.
      const wrongKind = await create(admin.token, { name: "Courroie", categoryCode: "FUEL" });
      expect(wrongKind.status).toBe(422);
      expect(wrongKind.body.error?.code).toBe("REFERENCE_NOT_FOUND");

      const unknown = await create(admin.token, { name: "Courroie", categoryCode: "NOPE" });
      expect(unknown.status).toBe(422);
      expect(unknown.body.error?.code).toBe("REFERENCE_NOT_FOUND");
    });

    it("refuses Finance and drivers", async () => {
      for (const actor of [finance, driver]) {
        const reply = await create(actor.token, { name: `Ampoule ${randomUUID().slice(0, 4)}` });
        expect(reply.status).toBe(403);
        expect(reply.body.error?.code).toBe("ROLE_FORBIDDEN");
      }
    });

    it("replays an exact retry instead of creating the part twice", async () => {
      const id = randomUUID();
      const envelope = { commandId: randomUUID(), idempotencyKey: `part-${id}` };
      const payload = { id, name: "Huile moteur 15W40", unit: "LITRE" };
      const first = await api.send(technician.token, "create-inventory-item", payload, envelope);
      const again = await api.send(technician.token, "create-inventory-item", payload, envelope);
      expect(first.status).toBe(200);
      expect(again.status).toBe(200);
      expect(again.body.idempotentReplay).toBe(true);
    });

    it("lets Direction and the Administrateur edit a part against its version, and deactivate it", async () => {
      const id = randomUUID();
      await api.ok(technician.token, "create-inventory-item", { id, name: "Ampoule H4", unit: "PIECE" });
      const edit = {
        itemId: id,
        name: "Ampoule H4 12V",
        unit: "PAIR",
        categoryCode: "FILTERS",
        minimumQuantity: 2,
        active: true,
      };

      const noVersion = await api.send(admin.token, "update-inventory-item", edit);
      expect(noVersion.body.error?.code).toBe("EXPECTED_VERSION_REQUIRED");

      const done = await api.ok(admin.token, "update-inventory-item", edit, { expectedVersion: 1 });
      expect(done.rowVersion).toBe(2);
      expect(await item(id)).toMatchObject({
        name: "Ampoule H4 12V",
        nameKey: "ampoule h4 12v",
        unit: "PAIR",
        categoryId: partCategoryId,
        minimumQuantity: 2,
      });

      const stale = await api.send(director.token, "update-inventory-item", { ...edit, active: false }, { expectedVersion: 1 });
      expect(stale.status).toBe(409);
      expect(stale.body.error?.code).toBe("VERSION_CONFLICT");

      await api.ok(director.token, "update-inventory-item", { ...edit, categoryCode: null, minimumQuantity: null, active: false }, { expectedVersion: 2 });
      expect(await item(id)).toMatchObject({ active: false, categoryId: null, minimumQuantity: null, rowVersion: 3 });

      const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.entityId, id));
      const last = events.find((event) => event.eventType === "inventory_item.updated" && event.changedFields?.includes("active"));
      expect(last?.changedFields).toEqual(["categoryId", "minimumQuantity", "active", "rowVersion"]);
    });

    it("refuses renaming a part onto another part's name, but lets a part keep or re-case its own", async () => {
      const id = randomUUID();
      await api.ok(admin.token, "create-inventory-item", { id, name: "Bougie", unit: "PIECE" });
      const edit = { itemId: id, unit: "PIECE", categoryCode: null, minimumQuantity: null, active: true };

      const taken = await api.send(admin.token, "update-inventory-item", { ...edit, name: "filtre a huile" }, { expectedVersion: 1 });
      expect(taken.status).toBe(409);
      expect(taken.body.error?.code).toBe("INVENTORY_ITEM_NAME_TAKEN");

      await api.ok(admin.token, "update-inventory-item", { ...edit, name: "BOUGIE" }, { expectedVersion: 1 });
      expect((await item(id)).name).toBe("BOUGIE");
    });

    it("refuses a technician's edit", async () => {
      const id = randomUUID();
      await api.ok(technician.token, "create-inventory-item", { id, name: "Fusible 10A", unit: "PIECE" });
      const reply = await api.send(
        technician.token,
        "update-inventory-item",
        { itemId: id, name: "Fusible 15A", unit: "PIECE", categoryCode: null, minimumQuantity: null, active: true },
        { expectedVersion: 1 },
      );
      expect(reply.status).toBe(403);
      expect(reply.body.error?.code).toBe("ROLE_FORBIDDEN");
    });

    it("cannot reach another workspace's part", async () => {
      const foreign = await seedWorkspace(ctx.db);
      const foreignAdmin = await seedActor(ctx.db, { workspaceId: foreign.workspace.id, role: "ADMIN" });
      await setModule(ctx.db, foreign.workspace.id, "INVENTORY", true);
      const foreignId = randomUUID();
      await api.ok(foreignAdmin.token, "create-inventory-item", { id: foreignId, name: "Filtre à huile", unit: "PIECE" });

      const reply = await api.send(
        admin.token,
        "update-inventory-item",
        { itemId: foreignId, name: "Volé", unit: "PIECE", categoryCode: null, minimumQuantity: null, active: true },
        { expectedVersion: 1 },
      );
      expect(reply.status).toBe(422);
      expect(reply.body.error?.code).toBe("REFERENCE_NOT_FOUND");
    });
  });

  describe("ensureDefaultStockLocation", () => {
    it("creates the branch's Magasin principal once and finds it afterwards", async () => {
      const commandId = (await api.ok(admin.token, "create-inventory-item", { id: randomUUID(), name: "Joint de culasse", unit: "PIECE" })).commandId;
      const auth: CommandContext = {
        workspaceId,
        principalId: admin.principalId,
        principalType: "HUMAN",
        membershipId: admin.membershipId,
        role: "ADMIN",
        branchScope: "ALL",
      };
      const envelope = { commandId, idempotencyKey: "x", origin: "API", sourceArtifactIds: [] } as CommandEnvelope;

      const first = await inWorkspace(ctx.db, workspaceId, (tx) => ensureDefaultStockLocation(tx, auth, envelope, branchId));
      const second = await inWorkspace(ctx.db, workspaceId, (tx) => ensureDefaultStockLocation(tx, auth, envelope, branchId));
      expect(first.created).toBe(true);
      expect(second).toEqual({ id: first.id, created: false });

      const rows = await ctx.db.select().from(stockLocations).where(eq(stockLocations.branchId, branchId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ name: DEFAULT_STOCK_LOCATION_NAME, isDefault: true, createdByCommandId: commandId });
    });
  });
});
