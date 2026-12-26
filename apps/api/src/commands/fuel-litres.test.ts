import { randomUUID } from "node:crypto";
import {
  assetDetail,
  financialEntryDetail,
  fleetUsageResponse,
  vehicleHistoryResponse,
} from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../db/client.js";
import { auditEvents, categories, financialEntries } from "../db/schema.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";

/** #766: litres on a fuel expense, and the fuel type and tank size they are read against. */
describe("fuel litres", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let driver: Actor;
  let truck: string;
  let other: string;
  const today = currentBusinessDate(new Date(), "Africa/Douala");

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    api = apiClient(ctx.app);
    workspaceId = (await seedWorkspace(db)).workspace.id;
    director = await seedActor(db, { workspaceId, role: "DIRECTOR", allBranches: true });
    finance = await seedActor(db, { workspaceId, role: "FINANCE", allBranches: true });
    driver = await seedActor(db, { workspaceId, role: "DRIVER", allBranches: true });
    truck = await register("LIT-001");
    other = await register("LIT-002");
    await api.ok(director.token, "update-asset-details", { assetId: truck, fuelTypeCode: "DIESEL", tankLitres: 400 }, { expectedVersion: 2 }, 2);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function register(assetCode: string) {
    const assetId = randomUUID();
    await api.ok(director.token, "register-asset", {
      assetId, assetCode, assetClassCode: "TRUCK", templateCode: "TRUCKING", branchCode: "DLA",
    });
    await api.ok(director.token, "commission-asset", { assetId }, { expectedVersion: 1 });
    return assetId;
  }

  const fuel = (amountMinor: number, extra: Record<string, unknown> = {}) => ({
    entryId: randomUUID(),
    branchCode: "DLA",
    categoryCode: "FUEL",
    economicDate: today,
    amountMinor,
    paymentMethod: "CASH",
    postings: [{ assetId: truck, amountMinor }],
    ...extra,
  });
  const record = (payload: Record<string, unknown>, by: Actor = driver, version = 3) =>
    api.send(by.token, "record-expense", payload, {}, version);
  const edit = (entryId: string, changes: Record<string, unknown>, expectedVersion: number, version = 2) => {
    const amountMinor = (changes.amountMinor as number | undefined) ?? 150_000;
    return api.send(driver.token, "update-pending-entry", {
      entryId, categoryCode: "FUEL", economicDate: today, paymentMethod: "CASH",
      postings: [{ assetId: truck, amountMinor }], ...changes, amountMinor,
    }, { expectedVersion }, version);
  };
  const stored = async (entryId: string) => {
    const [row] = await db.select().from(financialEntries).where(eq(financialEntries.id, entryId));
    return row;
  };
  const detail = async (entryId: string) => {
    const reply = await api.get(finance.token, `/v1/finance/entries/${entryId}`);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return financialEntryDetail.parse(reply.body);
  };

  describe("recording", () => {
    it("saves the litres with the entry and shows them", async () => {
      const payload = fuel(290_000, { litres: 350 });
      const reply = await record(payload);
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(reply.body.warnings).not.toContain("LITRES_ABOVE_TANK");
      expect(await stored(payload.entryId)).toMatchObject({ litres: 350, amountMinor: 290_000n });
      expect(await detail(payload.entryId)).toMatchObject({ litres: 350, litresAboveTank: null });
    });

    it("saves more litres than the tank holds, and holds the entry for review whatever its amount", async () => {
      for (const by of [driver, director]) {
        const payload = fuel(45_000, { litres: 450 });
        const reply = await record(payload, by);
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        expect(reply.body.recordStatus).toBe("SUBMITTED");
        expect(reply.body.warnings).toEqual(expect.arrayContaining(["LITRES_ABOVE_TANK"]));
        expect(await detail(payload.entryId)).toMatchObject({ litres: 450, litresAboveTank: 400 });
      }
    });

    it("posts a small entry whose litres fit the tank exactly", async () => {
      const reply = await record(fuel(45_000, { litres: 400 }));
      expect(reply.body).toMatchObject({ recordStatus: "POSTED" });
    });

    it("judges nothing without a tank size, or when the litres are shared by two vehicles", async () => {
      const noTank = await record(fuel(45_000, { litres: 900, postings: [{ assetId: other, amountMinor: 45_000 }] }));
      const shared = await record(fuel(45_000, {
        litres: 450,
        postings: [{ assetId: truck, amountMinor: 20_000 }, { assetId: other, amountMinor: 25_000 }],
      }));
      for (const reply of [noTank, shared]) {
        expect(reply.body.recordStatus, JSON.stringify(reply.body)).toBe("POSTED");
        expect(reply.body.warnings).not.toContain("LITRES_ABOVE_TANK");
      }
    });

    it("refuses litres on another category", async () => {
      const payload = fuel(45_000, { categoryCode: "TOLLS", litres: 40 });
      expect(await record(payload)).toMatchObject({
        status: 422,
        body: { error: { code: "VALIDATION_FAILED", metadata: { issues: [{ path: ["litres"] }] } } },
      });
      expect(await stored(payload.entryId)).toBeUndefined();
    });

    it("keeps v2 working, with the litres not recorded", async () => {
      const payload = fuel(45_000);
      expect((await record(payload, driver, 2)).body).toMatchObject({ recordStatus: "POSTED" });
      expect(await detail(payload.entryId)).toMatchObject({ litres: null, litresAboveTank: null });
    });
  });

  describe("editing while it waits", () => {
    it("changes the litres and keeps the before and after", async () => {
      const payload = fuel(150_000, { litres: 180 });
      await record(payload);
      expect((await edit(payload.entryId, { litres: 200.5 }, 1)).status).toBe(200);
      expect(await stored(payload.entryId)).toMatchObject({ litres: 200.5, rowVersion: 2 });
      const [event] = await db.select().from(auditEvents)
        .where(and(eq(auditEvents.entityId, payload.entryId), eq(auditEvents.eventType, "financial_entry.updated")));
      expect(event).toMatchObject({
        beforeState: expect.objectContaining({ litres: 180 }),
        afterState: expect.objectContaining({ litres: 200.5 }),
        changedFields: expect.arrayContaining(["litres"]),
      });
    });

    it("clears the litres left out", async () => {
      const payload = fuel(150_000, { litres: 180 });
      await record(payload);
      expect((await edit(payload.entryId, {}, 1)).status).toBe(200);
      expect((await stored(payload.entryId))?.litres).toBeNull();
    });

    it("cannot slip an impossible fill-up into the auto-approve band", async () => {
      const payload = fuel(150_000, { litres: 180 });
      await record(payload);
      const reply = await edit(payload.entryId, { amountMinor: 45_000, litres: 450 }, 1);
      expect(reply.body).toMatchObject({ recordStatus: "SUBMITTED" });
      expect(reply.body.warnings).toContain("LITRES_ABOVE_TANK");
    });

    it("v1 keeps the litres it cannot name, and drops them when the entry stops being fuel", async () => {
      const payload = fuel(150_000, { litres: 180 });
      await record(payload);
      expect((await edit(payload.entryId, { description: "Plein" }, 1, 1)).status).toBe(200);
      expect(await stored(payload.entryId)).toMatchObject({ litres: 180, description: "Plein" });
      const moved = await edit(payload.entryId, { categoryCode: "TOLLS" }, 2, 1);
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      expect((await stored(payload.entryId))?.litres).toBeNull();
    });
  });

  it("the database refuses changing a decided entry's litres", async () => {
    const payload = fuel(45_000, { litres: 60 });
    await record(payload);
    await expect(
      db.update(financialEntries).set({ litres: 61 }).where(eq(financialEntries.id, payload.entryId)),
    ).rejects.toThrow();
  });

  describe("the vehicle's fuel type and tank size", () => {
    const details = (assetId: string, changes: Record<string, unknown>, expectedVersion: number) =>
      api.send(director.token, "update-asset-details", { assetId, ...changes }, { expectedVersion }, 2);
    const vehicle = async (assetId: string) =>
      assetDetail.parse((await api.get(director.token, `/v1/assets/${assetId}`)).body);

    it("shows both on the vehicle, and in its history by name", async () => {
      expect(await vehicle(truck)).toMatchObject({
        fuelType: { code: "DIESEL", labelEn: "Diesel" },
        tankLitres: 400,
      });
      const history = vehicleHistoryResponse.parse((await api.get(director.token, `/v1/assets/${truck}/history`)).body);
      expect(history.items.find((item) => item.eventType === "asset.details_updated")?.changes).toEqual([
        { field: "fuelTypeCode", kind: "VALUE", before: null, after: { labelFr: "Gasoil", labelEn: "Diesel" } },
        { field: "tankLitres", kind: "VALUE", before: null, after: 400 },
      ]);
    });

    it("says nothing for a vehicle nobody described", async () => {
      expect(await vehicle(other)).toMatchObject({ fuelType: null, tankLitres: null });
    });

    it("refuses a fuel type that is not on the company's list, and keeps one turned off since", async () => {
      const id = await register("LIT-003");
      expect(await details(id, { fuelTypeCode: "KEROSENE" }, 2)).toMatchObject({
        status: 422,
        body: { error: { code: "REFERENCE_NOT_FOUND" } },
      });
      expect((await details(id, { fuelTypeCode: "PETROL" }, 2)).status).toBe(200);
      const petrol = and(eq(categories.workspaceId, workspaceId), eq(categories.kind, "FUEL_TYPE"), eq(categories.code, "PETROL"));
      await db.update(categories).set({ active: false }).where(petrol);
      try {
        expect((await details(id, { fuelTypeCode: "PETROL", tankLitres: 60 }, 3)).status).toBe(200);
        expect(await vehicle(id)).toMatchObject({ fuelType: { code: "PETROL" }, tankLitres: 60 });
      } finally {
        await db.update(categories).set({ active: true }).where(petrol);
      }
    });
  });

  describe("litres per 100 km", () => {
    const usage = async (assetId: string) => {
      const body = fleetUsageResponse.parse((await api.get(director.token, "/v1/assets/usage")).body);
      return body.vehicles.find((row) => row.assetId === assetId)?.money?.litresPer100Km;
    };
    const fill = async (assetId: string, litres?: number) => {
      const payload = fuel(50_000, { postings: [{ assetId, amountMinor: 50_000 }], ...(litres === undefined ? {} : { litres }) });
      expect((await record(payload)).body).toMatchObject({ recordStatus: "POSTED" });
      return payload.entryId;
    };
    const drive = async (assetId: string) => {
      for (const [value, msAgo] of [[10_000, 40 * 86_400_000], [10_800, 60_000]] as const) {
        await api.ok(director.token, "record-meter-reading", {
          readingId: randomUUID(), assetId, readingType: "ODOMETER", value,
          observedAt: new Date(Date.now() - msAgo).toISOString(), source: "MANUAL",
        });
      }
    };

    it("divides the month's litres by its km, once per entry", async () => {
      const id = await register("LIT-010");
      await drive(id);
      await fill(id, 100);
      const split = fuel(50_000, {
        litres: 160,
        postings: [{ assetId: id, amountMinor: 20_000 }, { assetId: id, amountMinor: 30_000 }],
      });
      expect((await record(split)).body).toMatchObject({ recordStatus: "POSTED" });
      expect(await usage(id)).toBe(32.5);
    });

    it("is not known once one fill-up has no litres, and known again when it is cancelled", async () => {
      const id = await register("LIT-011");
      await drive(id);
      await fill(id, 200);
      const silent = await fill(id);
      expect(await usage(id)).toBeNull();
      await api.ok(director.token, "reverse-entry", {
        originalEntryId: silent, reversalEntryId: randomUUID(), reasonCode: "WRONG_DETAILS",
      }, { expectedVersion: 1 }, 2);
      expect(await usage(id)).toBe(25);
    });

    it("is not known while a fill-up waits for approval, and known once it is decided", async () => {
      const id = await register("LIT-014");
      await drive(id);
      await fill(id, 100);
      const waits = async (litres: number) => {
        const payload = fuel(150_000, { litres, postings: [{ assetId: id, amountMinor: 150_000 }] });
        expect((await record(payload)).body).toMatchObject({ recordStatus: "SUBMITTED" });
        return payload.entryId;
      };
      const approved = await waits(160);
      expect(await usage(id)).toBeNull();
      await api.ok(director.token, "approve-entry", { entryId: approved }, { expectedVersion: 1 });
      expect(await usage(id)).toBe(32.5);
      const refused = await waits(200);
      expect(await usage(id)).toBeNull();
      await api.ok(director.token, "reject-entry", { entryId: refused, reason: "Pas de reçu" }, { expectedVersion: 1 });
      expect(await usage(id)).toBe(32.5);
    });

    it("is not known without km, or when a fill-up was shared", async () => {
      const parked = await register("LIT-012");
      await fill(parked, 200);
      expect(await usage(parked)).toBeNull();
      const shared = await register("LIT-013");
      await drive(shared);
      const both = fuel(50_000, {
        litres: 100,
        postings: [{ assetId: shared, amountMinor: 25_000 }, { assetId: other, amountMinor: 25_000 }],
      });
      expect((await record(both)).body).toMatchObject({ recordStatus: "POSTED" });
      expect(await usage(shared)).toBeNull();
    });
  });
});
