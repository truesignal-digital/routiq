import { randomUUID } from "node:crypto";
import { notificationsResponse } from "@routiq/contracts";
import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { assets, branches, notifications, sourceArtifacts, workspaces } from "../../db/schema.js";
import { inWorkspace } from "../../db/tenant.js";
import { addDays, currentBusinessDate } from "../../reads/business-date.js";
import { apiClient, seedActor, type Actor } from "../../test/client.js";
import { createTestApp } from "../../test/fixture.js";
import { seedAsset, seedWorkspace } from "../../test/seed.js";
import { setModule } from "../../test/vendor.js";
import { DAILY_LOOKBACK_DAYS, registerDailyCheck, writeDailyNotices, type DailyNotice } from "./daily.js";

/**
 * What time alone brings (#756): documents that expire and receipts that never
 * came. Every test passes the day it wants, so no clock is faked.
 */
describe("the daily check", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let people: Record<string, Actor>;
  let truck: string;
  const today = currentBusinessDate(new Date(), "Africa/Douala");

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  beforeEach(async () => {
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    people = {
      director: await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" }),
      admin: await seedActor(ctx.db, { workspaceId, role: "ADMIN" }),
      yaoundeAdmin: await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] }),
      finance: await seedActor(ctx.db, { workspaceId, role: "FINANCE" }),
      cashier: await seedActor(ctx.db, { workspaceId, role: "CASHIER" }),
      technician: await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" }),
      driver: await seedActor(ctx.db, { workspaceId, role: "DRIVER" }),
    };
    truck = await seedAsset(ctx.app, people["director"]!.token, { assetCode: "VH003" });
  });

  const check = (day: string, id = workspaceId) => inWorkspace(ctx.db, id, (tx) => writeDailyNotices(tx, id, day));

  async function told(entityId: string) {
    const rows = await ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.entityId, entityId)))
      .orderBy(asc(notifications.createdAt));
    return rows
      .map((row) => ({
        who: Object.entries(people).find(([, actor]) => actor.membershipId === row.membershipId)?.[0],
        event: row.event,
        settled: row.settledAt !== null,
      }))
      .sort((a, b) => a.event.localeCompare(b.event) || String(a.who).localeCompare(String(b.who)));
  }
  const open = async (entityId: string, event: string) =>
    (await told(entityId)).filter((row) => row.event === event && !row.settled).map((row) => row.who);

  async function paper(expiresAt: string, supersedesDocumentId?: string, envelope = {}) {
    const documentId = randomUUID();
    const payload = {
      documentId,
      assetId: truck,
      documentTypeCode: "INSURANCE",
      expiresAt,
      ...(supersedesDocumentId === undefined ? {} : { supersedesDocumentId }),
    };
    await api.ok(people["admin"]!.token, "add-or-renew-document", payload, envelope);
    return documentId;
  }

  async function expense(amountMinor = 20_000, envelope = {}, who = "cashier", posting = {}) {
    const entryId = randomUUID();
    const payload = {
      entryId,
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: today,
      amountMinor,
      paymentMethod: "CASH",
      postings: [{ amountMinor, ...posting }],
    };
    await api.ok(people[who]!.token, "record-expense", payload, envelope);
    return entryId;
  }

  async function attachReceipt(entryId: string) {
    const id = randomUUID();
    await ctx.db.insert(sourceArtifacts).values({
      id,
      workspaceId,
      storageKey: `t/${id}`,
      mimeType: "image/jpeg",
      sizeBytes: 10n,
      sha256: id.replaceAll("-", "").repeat(2),
      uploadedByPrincipalId: people["cashier"]!.principalId,
    });
    await api.ok(
      people["cashier"]!.token,
      "attach-evidence",
      { entryId, artifactIds: [id] },
      { sourceArtifactIds: [id] },
    );
  }

  const IMPORTED = { origin: "CSV_IMPORT" };
  const READERS = ["admin", "director", "finance", "technician"];

  describe("a document", () => {
    it("tells the people whose To do shows it, once on entering its last 30 days and once on its last day", async () => {
      const id = await paper(addDays(today, 40));
      await check(addDays(today, 9));
      expect(await told(id)).toEqual([]);

      for (const day of [10, 11, 12, 30]) await check(addDays(today, day));
      expect(await told(id)).toEqual(READERS.map((who) => ({ who, event: "DOCUMENT_EXPIRING", settled: false })));

      for (const day of [40, 41, 60]) await check(addDays(today, day));
      expect(await open(id, "DOCUMENT_LAST_DAY")).toEqual(READERS);
      expect(await told(id)).toHaveLength(2 * READERS.length);
    });

    it("is told by the next check when the server was off on the day", async () => {
      const id = await paper(addDays(today, 40));
      await check(addDays(today, 13));
      expect(await open(id, "DOCUMENT_EXPIRING")).toEqual(READERS);
      await check(addDays(today, 43));
      expect(await open(id, "DOCUMENT_LAST_DAY")).toEqual(READERS);
    });

    it("is not told when it crossed the line long before the company's first check", async () => {
      const entered = await paper(addDays(today, 40));
      await check(addDays(today, 10 + DAILY_LOOKBACK_DAYS + 1));
      expect(await told(entered)).toEqual([]);
      await check(addDays(today, 40 + DAILY_LOOKBACK_DAYS + 1));
      expect(await told(entered)).toEqual([]);
    });

    it("recorded with 12 days left is told at once; recorded already expired is not", async () => {
      const short = await paper(addDays(today, 12));
      const expired = await paper(addDays(today, -2));
      await check(today);
      expect(await open(short, "DOCUMENT_EXPIRING")).toEqual(READERS);
      expect(await told(expired)).toEqual([]);
    });

    it("that was renewed closes its notices at once and is never told again", async () => {
      const old = await paper(addDays(today, 12));
      await check(today);
      const renewed = await paper(addDays(today, 377), old);
      expect(await open(old, "DOCUMENT_EXPIRING")).toEqual([]);
      await check(addDays(today, 12));
      expect(await open(old, "DOCUMENT_LAST_DAY")).toEqual([]);
      expect(await told(renewed)).toEqual([]);
    });

    it("goes with its vehicle to the new branch, whose people the next check tells", async () => {
      const id = await paper(addDays(today, 40));
      const move = (branchCode: string, expectedVersion: number) =>
        api.ok(people["finance"]!.token, "assign-asset", { assetId: truck, branchCode }, { expectedVersion });
      const bellOf = async (who: string) => {
        const { body } = await api.get(people[who]!.token, "/v1/notifications");
        return (body as { items: { entityId: string }[] }).items.filter((item) => item.entityId === id).length;
      };
      const [douala] = await ctx.db
        .select()
        .from(branches)
        .where(and(eq(branches.workspaceId, workspaceId), eq(branches.code, "DLA")));
      people["doualaAdmin"] = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala!.id] });

      await check(addDays(today, 10));
      expect([await bellOf("doualaAdmin"), await bellOf("yaoundeAdmin")]).toEqual([1, 0]);

      await move("YDE", 1);
      expect([await bellOf("doualaAdmin"), await bellOf("yaoundeAdmin")]).toEqual([0, 0]);
      await check(addDays(today, 11));
      expect([await bellOf("doualaAdmin"), await bellOf("yaoundeAdmin"), await bellOf("director")]).toEqual([0, 1, 1]);
    });

    it("closes at the next check when its vehicle was sold, and is not told again", async () => {
      const id = await paper(addDays(today, 12));
      await check(today);
      await ctx.db.update(assets).set({ lifecycleStatus: "SOLD" }).where(eq(assets.id, truck));
      await check(addDays(today, 1));
      expect(await open(id, "DOCUMENT_EXPIRING")).toEqual([]);
      await check(addDays(today, 12));
      expect(await open(id, "DOCUMENT_LAST_DAY")).toEqual([]);
    });

    it("from an import, or with the documents module off, tells nobody", async () => {
      const imported = await paper(addDays(today, 12), undefined, IMPORTED);
      await check(today);
      expect(await told(imported)).toEqual([]);

      const typed = await paper(addDays(today, 12));
      await setModule(ctx.db, workspaceId, "DOCUMENTS", false);
      await check(today);
      expect(await told(typed)).toEqual([]);
    });
  });

  describe("a missing receipt", () => {
    it("tells only the person who recorded the entry, once, from the day after", async () => {
      const id = await expense();
      await check(today);
      expect(await told(id)).toEqual([]);
      for (const day of [1, 2, 3]) await check(addDays(today, day));
      expect(await told(id)).toEqual([{ who: "cashier", event: "RECEIPT_MISSING", settled: false }]);
    });

    it("tells a technician about a repair's cost, and not about a store receipt they may not add a file to", async () => {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
      const itemId = randomUUID();
      await api.ok(people["admin"]!.token, "create-inventory-item", { id: itemId, name: "Pneu", unit: "PIECE" });
      const received = randomUUID();
      const purchase = {
        movementId: randomUUID(),
        entryId: received,
        itemId,
        branchCode: "DLA",
        quantity: 10,
        unitPriceMinor: 5_000,
        supplierName: "Garage Akwa",
        economicDate: today,
        paymentMethod: "CASH",
      };
      await api.ok(people["technician"]!.token, "receive-stock", purchase);
      const workOrderId = randomUUID();
      const repair = { workOrderId, assetId: truck, description: "Pompe à eau", expectedCostMinor: 60_000 };
      await api.ok(people["admin"]!.token, "create-work-order", repair);
      const cost = await expense(20_000, {}, "technician", { assetId: truck, workOrderId });
      await check(addDays(today, 1));
      expect(await told(received)).toEqual([]);
      expect(await open(cost, "RECEIPT_MISSING")).toEqual(["technician"]);
    });

    it("closes when the receipt arrives, and not when the entry is approved", async () => {
      const id = await expense(500_000);
      expect(await open(id, "ENTRY_WAITING")).not.toEqual([]);
      await check(addDays(today, 1));

      await api.ok(people["finance"]!.token, "approve-entry", { entryId: id }, { expectedVersion: 1 });
      expect(await open(id, "ENTRY_WAITING")).toEqual([]);
      expect(await open(id, "RECEIPT_MISSING")).toEqual(["cashier"]);

      await attachReceipt(id);
      expect(await open(id, "RECEIPT_MISSING")).toEqual([]);
    });

    it("leaves a waiting approval alone when the receipt arrives, and closes with a refused entry", async () => {
      const id = await expense(500_000);
      const refused = await expense(500_000);
      await check(addDays(today, 1));
      await attachReceipt(id);
      expect(await open(id, "ENTRY_WAITING")).not.toEqual([]);

      await api.ok(people["finance"]!.token, "reject-entry", { entryId: refused, reason: "Montant faux" }, { expectedVersion: 1 });
      expect(await open(refused, "RECEIPT_MISSING")).toEqual([]);
      expect(await open(refused, "ENTRY_REFUSED")).toEqual(["cashier"]);
    });

    it("closes at the next check when the entry was reversed", async () => {
      const id = await expense();
      await check(addDays(today, 1));
      await api.ok(people["director"]!.token, "reverse-entry", {
        reversalEntryId: randomUUID(),
        originalEntryId: id,
        reason: "Saisie en double",
      }, { expectedVersion: 1 });
      await check(addDays(today, 2));
      expect(await open(id, "RECEIPT_MISSING")).toEqual([]);
    });

    it("tells nobody when the receipt came the same day, or the entry was imported", async () => {
      const complete = await expense();
      await attachReceipt(complete);
      const imported = await expense(20_000, IMPORTED);
      await check(addDays(today, 1));
      expect(await told(complete)).toEqual([]);
      expect(await told(imported)).toEqual([]);
    });

    it("tells nobody while the finance module is off", async () => {
      const id = await expense();
      await setModule(ctx.db, workspaceId, "FINANCE", false);
      await check(addDays(today, 1));
      expect(await told(id)).toEqual([]);
    });
  });

  it("writes more notices in one run than one statement can carry", async () => {
    const [branch] = await ctx.db.select().from(branches).where(eq(branches.workspaceId, workspaceId));
    const { membershipId } = people["director"]!;
    const many = Array.from({ length: 9_000 }, (): DailyNotice => ({
      event: "DOCUMENT_LAST_DAY",
      entityType: "document",
      entityId: randomUUID(),
      branchId: branch!.id,
      moment: "crowd",
      facts: {
        assetId: truck,
        assetCode: "VH003",
        documentTypeLabelFr: "Assurance",
        documentTypeLabelEn: "Insurance",
        expiresAt: today,
      },
      recipients: [{ membershipId } as DailyNotice["recipients"][number]],
    }));
    const crowded = workspaceId;
    registerDailyCheck({
      module: "DOCUMENTS",
      stillStands: {},
      look: async (on) => (on.workspaceId === crowded ? many : []),
    });
    expect(await check(today)).toBe(many.length);
    expect(await check(today)).toBe(0);
  });

  it("reaches the bell with no name on it, and stays inside its company", async () => {
    const id = await paper(addDays(today, 12));
    const other = await seedWorkspace(ctx.db);
    expect(await check(today, other.workspace.id)).toBe(0);
    expect(await check(today)).toBe(READERS.length);
    expect(await check(today)).toBe(0);

    const { body } = await api.get(people["technician"]!.token, "/v1/notifications");
    const { items } = notificationsResponse.parse(body);
    expect(items).toEqual([
      expect.objectContaining({
        event: "DOCUMENT_EXPIRING",
        entityId: id,
        status: "UNREAD",
        actorName: null,
        facts: expect.objectContaining({ assetCode: "VH003", expiresAt: addDays(today, 12) }),
      }),
    ]);
  });

  it("cuts the day at the company's own midnight", async () => {
    // Fourteen hours ahead of UTC: already tomorrow there for most of our day.
    await ctx.db.update(workspaces).set({ timezone: "Pacific/Kiritimati" }).where(eq(workspaces.id, workspaceId));
    const there = currentBusinessDate(new Date(), "Pacific/Kiritimati");
    const id = await expense();
    await check(there);
    expect(await told(id)).toEqual([]);
    await check(addDays(there, 1));
    expect(await open(id, "RECEIPT_MISSING")).toEqual(["cashier"]);
  });
});
