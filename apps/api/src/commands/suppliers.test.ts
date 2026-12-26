import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, categories, financialEntries, parties } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";

/**
 * Suppliers (#754, ADR-0016): register-supplier, update-supplier, and
 * record-expense v2 naming a supplier from the list, beside v1 kept as shipped.
 */
describe("suppliers", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let driver: Actor;
  let cashier: Actor;
  let otherDirector: Actor;

  const expense = (overrides: Record<string, unknown> = {}) => ({
    entryId: randomUUID(),
    branchCode: "DLA",
    categoryCode: "FUEL",
    economicDate: new Date().toISOString().slice(0, 10),
    amountMinor: 25_000,
    paymentMethod: "CASH",
    postings: [{ amountMinor: 25_000 }],
    ...overrides,
  });

  async function register(actor: Actor, displayName: string, kind = "GARAGE", phone?: string) {
    const supplierId = randomUUID();
    const reply = await api.send(actor.token, "register-supplier", {
      supplierId,
      displayName,
      kind,
      ...(phone === undefined ? {} : { phone }),
    });
    return { supplierId, reply };
  }

  async function entryRow(entryId: string) {
    const [row] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
    return row!;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER" });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    const other = await seedWorkspace(ctx.db);
    otherDirector = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DIRECTOR" });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  describe("register-supplier", () => {
    it("registers a supplier from any role that records expenses, with its audit event", async () => {
      const { supplierId, reply } = await register(driver, "  Garage   Central Bonabéri ", "GARAGE", "699000000");
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ recordId: supplierId, rowVersion: 1 });

      const [row] = await ctx.db.select().from(parties).where(eq(parties.id, supplierId));
      expect(row).toMatchObject({
        workspaceId,
        displayName: "Garage   Central Bonabéri",
        normalizedName: "garage central bonabéri",
        partyType: "COMPANY",
        supplierKind: "GARAGE",
        phone: "699000000",
        active: true,
        rowVersion: 1,
      });
      const events = await ctx.db
        .select({ eventType: auditEvents.eventType, entityType: auditEvents.entityType })
        .from(auditEvents)
        .where(eq(auditEvents.entityId, supplierId));
      expect(events).toEqual([{ eventType: "supplier.registered", entityType: "supplier" }]);
    });

    it("refuses a second active supplier with the same name, ignoring case and spacing", async () => {
      const { supplierId } = await register(director, "Total Akwa", "FUEL_STATION");
      const { reply } = await register(cashier, "  total   AKWA", "FUEL_STATION");
      expect(reply.status).toBe(409);
      expect(reply.body.error).toEqual({ code: "PARTY_NAME_TAKEN", metadata: { partyId: supplierId } });
    });

    it("lets another workspace use the same name", async () => {
      await register(director, "Tradex Bonanjo", "FUEL_STATION");
      const { reply } = await register(otherDirector, "Tradex Bonanjo", "FUEL_STATION");
      expect(reply.status).toBe(200);
    });
  });

  describe("update-supplier", () => {
    it("renames, re-kinds and clears the phone at the expected version", async () => {
      const { supplierId } = await register(director, "Pièces Auto Deïdo", "PARTS_SELLER", "677000000");
      const reply = await api.send(
        finance.token,
        "update-supplier",
        { supplierId, displayName: "Pièces Auto Deïdo Sarl", kind: "OTHER", phone: null },
        { expectedVersion: 1 },
      );
      expect(reply.status).toBe(200);
      expect(reply.body.rowVersion).toBe(2);
      const [row] = await ctx.db.select().from(parties).where(eq(parties.id, supplierId));
      expect(row).toMatchObject({
        displayName: "Pièces Auto Deïdo Sarl",
        normalizedName: "pièces auto deïdo sarl",
        supplierKind: "OTHER",
        phone: null,
        rowVersion: 2,
      });
      const [event] = await ctx.db
        .select({ changedFields: auditEvents.changedFields })
        .from(auditEvents)
        .where(and(eq(auditEvents.entityId, supplierId), eq(auditEvents.eventType, "supplier.updated")));
      expect(event?.changedFields).toEqual(["displayName", "normalizedName", "supplierKind", "phone", "rowVersion"]);
    });

    it("requires the expected version and refuses a stale one", async () => {
      const { supplierId } = await register(director, "Garage Ndokoti");
      const missing = await api.send(director.token, "update-supplier", { supplierId, kind: "OTHER" });
      expect(missing.body.error?.code).toBe("EXPECTED_VERSION_REQUIRED");
      const stale = await api.send(director.token, "update-supplier", { supplierId, kind: "OTHER" }, { expectedVersion: 7 });
      expect(stale.body.error?.code).toBe("VERSION_CONFLICT");
    });

    it("refuses a rename onto an active name, frees a name on deactivation, and checks it again on reactivation", async () => {
      const first = await register(director, "Garage Bépanda");
      const second = await register(director, "Garage Bépanda 2");
      const rename = await api.send(
        director.token,
        "update-supplier",
        { supplierId: second.supplierId, displayName: "garage bépanda" },
        { expectedVersion: 1 },
      );
      expect(rename.body.error).toEqual({ code: "PARTY_NAME_TAKEN", metadata: { partyId: first.supplierId } });

      await api.ok(director.token, "update-supplier", { supplierId: first.supplierId, active: false }, { expectedVersion: 1 });
      await api.ok(
        director.token,
        "update-supplier",
        { supplierId: second.supplierId, displayName: "Garage Bépanda" },
        { expectedVersion: 1 },
      );
      const reactivate = await api.send(
        director.token,
        "update-supplier",
        { supplierId: first.supplierId, active: true },
        { expectedVersion: 2 },
      );
      expect(reactivate.body.error?.code).toBe("PARTY_NAME_TAKEN");
    });

    it("is not the field roles' to run", async () => {
      const { supplierId } = await register(director, "Garage Logbaba");
      const reply = await api.send(driver.token, "update-supplier", { supplierId, kind: "OTHER" }, { expectedVersion: 1 });
      expect(reply.status).toBe(403);
      expect(reply.body.error?.code).toBe("ROLE_FORBIDDEN");
    });

    it("answers REFERENCE_NOT_FOUND for another workspace's supplier", async () => {
      const { supplierId } = await register(otherDirector, "Garage Etranger");
      const reply = await api.send(director.token, "update-supplier", { supplierId, kind: "OTHER" }, { expectedVersion: 1 });
      expect(reply.status).toBe(422);
      expect(reply.body.error).toMatchObject({ code: "REFERENCE_NOT_FOUND", metadata: { referenceType: "supplier" } });
    });
  });

  /** Version 2 (#888): the company's own types, and how to reach a supplier. */
  describe("supplier types and contact details", () => {
    async function registerV2(actor: Actor, displayName: string, rest: Record<string, unknown>) {
      const supplierId = randomUUID();
      const reply = await api.send(actor.token, "register-supplier", { supplierId, displayName, ...rest }, {}, 2);
      return { supplierId, reply };
    }

    const types = (inWorkspace: string) =>
      ctx.db
        .select()
        .from(categories)
        .where(and(eq(categories.workspaceId, inWorkspace), eq(categories.kind, "SUPPLIER_TYPE")));

    async function kindOf(supplierId: string) {
      const [row] = await ctx.db.select().from(parties).where(eq(parties.id, supplierId));
      return row?.supplierKind;
    }

    it("adds a new type while adding the supplier, for any role that may add one, and audits both", async () => {
      const { supplierId, reply } = await registerV2(driver, "Pneus Akwa", { type: { label: " Vendeur de  pneus" } });
      expect(reply.status).toBe(200);
      expect(await kindOf(supplierId)).toBe("VENDEUR_DE_PNEUS");

      const added = (await types(workspaceId)).find((type) => type.code === "VENDEUR_DE_PNEUS");
      expect(added).toMatchObject({ labelFr: "Vendeur de  pneus", labelEn: "Vendeur de  pneus", active: true });
      const events = await ctx.db
        .select({ eventType: auditEvents.eventType, principal: auditEvents.actorPrincipalId })
        .from(auditEvents)
        .where(eq(auditEvents.entityId, added!.id));
      expect(events).toEqual([{ eventType: "category.created", principal: driver.principalId }]);

      const offered = (await api.get(cashier.token, "/v1/categories?kind=SUPPLIER_TYPE")).body as {
        categories: Array<{ code: string }>;
      };
      expect(offered.categories.map((type) => type.code)).toContain("VENDEUR_DE_PNEUS");
    });

    it("reuses a type of the same name, whatever its case, accents or language", async () => {
      const before = (await types(workspaceId)).length;
      const french = await registerV2(cashier, "Pièces Mboppi", { type: { label: "vendeur de pieces" } });
      const english = await registerV2(cashier, "Pièces Ndokoti", { type: { label: "PARTS  seller" } });
      expect(await kindOf(french.supplierId)).toBe("PARTS_SELLER");
      expect(await kindOf(english.supplierId)).toBe("PARTS_SELLER");
      expect((await types(workspaceId)).length).toBe(before);
    });

    it("offers a retired type again when someone names it", async () => {
      await registerV2(director, "Lavage Bali", { type: { label: "Lavage" } });
      const retired = (await types(workspaceId)).find((type) => type.code === "LAVAGE")!;
      await api.ok(director.token, "deactivate-category", { categoryId: retired.id });

      const byCode = await registerV2(cashier, "Lavage Bonapriso", { type: { code: "LAVAGE" } });
      expect(byCode.reply.body.error).toMatchObject({ code: "REFERENCE_NOT_FOUND" });
      const byName = await registerV2(cashier, "Lavage Bonapriso", { type: { label: "lavage" } });
      expect(byName.reply.status).toBe(200);
      expect((await types(workspaceId)).find((type) => type.id === retired.id)).toMatchObject({ active: true, rowVersion: 3 });
    });

    it("gives two names that make the same code two types", async () => {
      const first = await registerV2(director, "Assureur A", { type: { label: "Assurance/auto" } });
      const second = await registerV2(director, "Assureur B", { type: { label: "Assurance (auto)" } });
      expect(await kindOf(first.supplierId)).toBe("ASSURANCE_AUTO");
      expect(await kindOf(second.supplierId)).toBe("ASSURANCE_AUTO_2");
    });

    it("gives two people adding the same new type at once one type", async () => {
      const replies = await Promise.all(
        ["Remorquage A", "Remorquage B", "Remorquage C"].map((name) =>
          registerV2(driver, name, { type: { label: "Remorquage" } }),
        ),
      );
      expect(replies.map(({ reply }) => reply.status)).toEqual([200, 200, 200]);
      expect((await types(workspaceId)).filter((type) => type.labelFr === "Remorquage")).toHaveLength(1);
    });

    it("keeps one company's types out of another's", async () => {
      await registerV2(director, "Peinture Bassa", { type: { label: "Peinture" } });
      const reply = await registerV2(otherDirector, "Peinture Mvan", { type: { code: "PEINTURE" } });
      expect(reply.reply.status).toBe(422);
      const offered = (await api.get(otherDirector.token, "/v1/categories?kind=SUPPLIER_TYPE")).body as {
        categories: Array<{ code: string }>;
      };
      expect(offered.categories.map((type) => type.code)).toEqual(["FUEL_STATION", "GARAGE", "OTHER", "PARTS_SELLER"]);
    });

    it("leaves no type behind when the supplier is refused", async () => {
      await registerV2(director, "Garage Unique", { type: { code: "GARAGE" } });
      const refused = await registerV2(director, "garage unique", { type: { label: "Type orphelin" } });
      expect(refused.reply.body.error?.code).toBe("PARTY_NAME_TAKEN");
      expect((await types(workspaceId)).some((type) => type.labelFr === "Type orphelin")).toBe(false);
    });

    it("records how to reach the supplier, changes one detail and clears another", async () => {
      const contact = {
        contactName: "Mama Ngono",
        phone: "699 11 22 33",
        email: "pneus@example.cm",
        address: "Rue Joss",
        town: "Douala",
        locationNote: "derrière la station Total",
      };
      const { supplierId } = await registerV2(director, "Pneus Joss", { type: { code: "OTHER" }, ...contact });
      const [created] = await ctx.db.select().from(parties).where(eq(parties.id, supplierId));
      expect(created).toMatchObject(contact);

      await api.ok(finance.token, "update-supplier", { supplierId, town: "Limbé", email: null }, { expectedVersion: 1 }, 2);
      const [changed] = await ctx.db.select().from(parties).where(eq(parties.id, supplierId));
      expect(changed).toMatchObject({ ...contact, town: "Limbé", email: null, supplierKind: "OTHER", rowVersion: 2 });
      const [event] = await ctx.db
        .select({ changedFields: auditEvents.changedFields })
        .from(auditEvents)
        .where(and(eq(auditEvents.entityId, supplierId), eq(auditEvents.eventType, "supplier.updated")));
      expect(event?.changedFields).toEqual(["email", "town", "rowVersion"]);
    });

    it("refuses an edit that changes nothing, and lets a supplier keep a retired type", async () => {
      const { supplierId } = await registerV2(director, "Vidange Deïdo", { type: { label: "Vidange" } });
      const same = await api.send(
        director.token,
        "update-supplier",
        { supplierId, displayName: "Vidange Deïdo", type: { code: "VIDANGE" } },
        { expectedVersion: 1 },
        2,
      );
      expect(same.body.error).toMatchObject({ code: "INVALID_STATE_TRANSITION", metadata: { reason: "no_change" } });

      const type = (await types(workspaceId)).find((candidate) => candidate.code === "VIDANGE")!;
      await api.ok(director.token, "deactivate-category", { categoryId: type.id });
      await api.ok(
        director.token,
        "update-supplier",
        { supplierId, type: { code: "VIDANGE" }, town: "Douala" },
        { expectedVersion: 1 },
        2,
      );
    });

    it("keeps update-supplier v2 from the field roles", async () => {
      const { supplierId } = await registerV2(director, "Garage Makepe", { type: { code: "GARAGE" } });
      const reply = await api.send(cashier.token, "update-supplier", { supplierId, town: "Douala" }, { expectedVersion: 1 }, 2);
      expect(reply.body.error?.code).toBe("ROLE_FORBIDDEN");
    });
  });

  describe("record-expense v2", () => {
    it("links the supplier and writes its name at that moment into the payee text", async () => {
      const { supplierId } = await register(director, "Garage Akwa Nord");
      const payload = expense({ supplierId, counterpartyName: "typed over" });
      const recorded = await api.ok(driver.token, "record-expense", payload, {}, 2);
      expect(recorded.recordStatus).toBe("POSTED");
      expect(await entryRow(payload.entryId)).toMatchObject({
        partyId: supplierId,
        counterpartyName: "Garage Akwa Nord",
      });

      // A later rename leaves what the entry said alone.
      await api.ok(director.token, "update-supplier", { supplierId, displayName: "Garage Akwa" }, { expectedVersion: 1 });
      expect((await entryRow(payload.entryId)).counterpartyName).toBe("Garage Akwa Nord");
    });

    it("keeps typed text without a supplier", async () => {
      const payload = expense({ counterpartyName: "Vendeur du marché" });
      await api.ok(driver.token, "record-expense", payload, {}, 2);
      expect(await entryRow(payload.entryId)).toMatchObject({ partyId: null, counterpartyName: "Vendeur du marché" });
    });

    it("still accepts v1 as shipped, and refuses a supplierId on it", async () => {
      const payload = expense({ counterpartyName: "Total Akwa" });
      await api.ok(driver.token, "record-expense", payload, {}, 1);
      expect(await entryRow(payload.entryId)).toMatchObject({ partyId: null, counterpartyName: "Total Akwa" });

      const { supplierId } = await register(director, "Garage V1");
      const withSupplier = expense({ supplierId });
      await api.ok(driver.token, "record-expense", withSupplier, {}, 1);
      // v1's schema strips the unknown key: the entry names no supplier.
      expect((await entryRow(withSupplier.entryId)).partyId).toBeNull();
    });

    it("refuses another workspace's supplier, an unknown one and an inactive one", async () => {
      const foreign = await register(otherDirector, "Garage Ailleurs");
      const inactive = await register(director, "Garage Fermé");
      await api.ok(director.token, "update-supplier", { supplierId: inactive.supplierId, active: false }, { expectedVersion: 1 });

      for (const supplierId of [foreign.supplierId, randomUUID(), inactive.supplierId]) {
        const payload = expense({ supplierId });
        const reply = await api.send(driver.token, "record-expense", payload, {}, 2);
        expect(reply.status).toBe(422);
        expect(reply.body.error).toEqual({
          code: "REFERENCE_NOT_FOUND",
          metadata: { referenceType: "supplier", referenceId: supplierId },
        });
        const rows = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, payload.entryId));
        expect(rows).toEqual([]);
      }
    });

    it("refuses a supplier from another workspace at the database too (composite tenant FK)", async () => {
      const foreign = await register(otherDirector, "Garage FK");
      const payload = expense({ counterpartyName: "x" });
      await api.ok(director.token, "record-expense", payload, {}, 2);
      await expect(
        ctx.db.update(financialEntries).set({ partyId: foreign.supplierId }).where(eq(financialEntries.id, payload.entryId)),
      ).rejects.toThrow();
    });

    it("puts the reversal under the same supplier, so it subtracts there", async () => {
      const { supplierId } = await register(director, "Garage Reversal");
      const payload = expense({ supplierId });
      await api.ok(finance.token, "record-expense", payload, {}, 2);
      const reversalEntryId = randomUUID();
      await api.ok(
        finance.token,
        "reverse-entry",
        { originalEntryId: payload.entryId, reversalEntryId, reasonCode: "ENTERED_TWICE" },
        { expectedVersion: 1 },
        2,
      );
      expect(await entryRow(reversalEntryId)).toMatchObject({
        partyId: supplierId,
        counterpartyName: "Garage Reversal",
        amountMinor: -25_000n,
      });
    });
  });

  describe("update-pending-entry on an entry naming a supplier", () => {
    async function pendingWithSupplier() {
      const { supplierId } = await register(director, `Garage Pending ${randomUUID().slice(0, 6)}`);
      // Above the recording band, so the driver's entry waits.
      const payload = expense({ supplierId, amountMinor: 250_000, postings: [{ amountMinor: 250_000 }] });
      const recorded = await api.ok(driver.token, "record-expense", payload, {}, 2);
      expect(recorded.recordStatus).toBe("SUBMITTED");
      const { entryId, branchCode: _branchCode, ...withSupplier } = payload;
      const { supplierId: _supplierId, ...rest } = withSupplier as typeof withSupplier & { supplierId: string };
      return { supplierId, entryId, rest };
    }

    it("keeps the supplier and its name when the edit sends the name back or leaves it out", async () => {
      const { supplierId, entryId, rest } = await pendingWithSupplier();
      const name = (await entryRow(entryId)).counterpartyName;
      await api.ok(driver.token, "update-pending-entry", { entryId, ...rest, counterpartyName: name, description: "Vidange" }, { expectedVersion: 1 });
      await api.ok(driver.token, "update-pending-entry", { entryId, ...rest, description: "Vidange moteur" }, { expectedVersion: 2 });
      expect(await entryRow(entryId)).toMatchObject({
        partyId: supplierId,
        counterpartyName: name,
        description: "Vidange moteur",
      });
    });

    it("refuses a different payee text, which would contradict the supplier", async () => {
      const { entryId, rest } = await pendingWithSupplier();
      const reply = await api.send(
        driver.token,
        "update-pending-entry",
        { entryId, ...rest, counterpartyName: "Autre garage" },
        { expectedVersion: 1 },
      );
      expect(reply.status).toBe(422);
      expect(reply.body.error).toEqual({
        code: "VALIDATION_FAILED",
        metadata: { issues: [{ code: "custom", path: ["counterpartyName"] }] },
      });
    });
  });
});
