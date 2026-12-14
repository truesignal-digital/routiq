import { randomUUID } from "node:crypto";
import { fleetUsageResponse, type FleetUsageResponse } from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { currentBusinessDate } from "./business-date.js";

/**
 * Known Km from any odometer reading (#755, ADR-0014). No trips anywhere: the
 * km come from readings recorded by the fuel, workshop and problem forms. Each
 * truck's first reading is 40 days ago, before any month's start, so it is
 * where the month's km start.
 * - KM001: 100 000 at a fill-up, then 101 200 with a problem report: 1 200 km.
 * - KM002: 50 000, then 49 000: a reading went down, km not known.
 * - KM003: one reading: nothing to compare, 0 km from no trips.
 * - KM004: 20 000, then 20 500 superseded by 20 300: 300 km.
 */
describe("Known Km from odometer readings (#755)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let director: Actor;
  let technician: Actor;
  let cashier: Actor;
  const asset: Record<string, string> = {};
  const today = currentBusinessDate(new Date(), "Africa/Douala");
  const now = Date.now();
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  const DAY = 24 * 60 * 60 * 1000;

  async function usage(actor: Actor): Promise<FleetUsageResponse> {
    const reply = await api.get(actor.token, "/v1/assets/usage");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return fleetUsageResponse.parse(reply.body);
  }
  const vehicle = (body: FleetUsageResponse, code: string) => {
    const found = body.vehicles.find((row) => row.assetCode === code);
    if (found === undefined) throw new Error(`${code} not listed`);
    return found;
  };
  const reading = (actor: Actor, code: string, value: number, msAgo: number, extra: Record<string, unknown> = {}) =>
    api.send(actor.token, "record-meter-reading", {
      readingId: randomUUID(),
      assetId: asset[code],
      readingType: "ODOMETER",
      value,
      observedAt: at(msAgo),
      source: "MANUAL",
      ...extra,
    });

  async function register(actor: Actor, code: string) {
    const assetId = randomUUID();
    await api.ok(actor.token, "register-asset", {
      assetId,
      assetCode: code,
      assetClassCode: "TRUCK",
      templateCode: "TRUCKING",
      branchCode: "DLA",
    });
    await api.ok(actor.token, "commission-asset", { assetId }, { expectedVersion: 1 });
    asset[code] = assetId;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    const workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", branchIds: [seeded.branch.id] });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER", branchIds: [seeded.branch.id] });
    for (const code of ["KM001", "KM002", "KM003", "KM004"]) await register(director, code);

    // KM001: a fill-up with its odometer, then a problem report with it.
    await api.ok(director.token, "record-expense", {
      entryId: randomUUID(),
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: today,
      amountMinor: 120_000,
      paymentMethod: "CASH",
      postings: [{ assetId: asset.KM001, amountMinor: 120_000 }],
    });
    expect((await reading(director, "KM001", 100_000, 40 * DAY)).status).toBe(200);
    await api.ok(director.token, "report-issue", { issueId: randomUUID(), assetId: asset.KM001, description: "Bruit", safetyCritical: false });
    expect((await reading(director, "KM001", 101_200, 60_000)).status).toBe(200);

    expect((await reading(director, "KM002", 50_000, 40 * DAY)).status).toBe(200);
    expect((await reading(director, "KM003", 70_000, 40 * DAY)).status).toBe(200);

    expect((await reading(director, "KM004", 20_000, 40 * DAY)).status).toBe(200);
    const misKeyed = randomUUID();
    expect((await reading(director, "KM004", 20_500, 120_000, { readingId: misKeyed })).status).toBe(200);
    expect(
      (await reading(director, "KM004", 20_300, 120_000, { supersedesReadingId: misKeyed, supersedeReason: "Mauvais chiffre" })).status,
    ).toBe(200);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("counts a vehicle's km from readings whatever recorded them, with no trip", async () => {
    const body = await usage(director);
    expect(body.vehicleKmRule).toBe("READINGS_THEN_TRIPS");
    expect(vehicle(body, "KM001").period).toEqual({
      km: 1200,
      known: true,
      source: "READINGS",
      readingDecreased: false,
      tripsClosed: 0,
      tripsFromOdometer: 0,
      tripsWithoutKm: 0,
    });
    // Fuel per km and cost per km use the new km: 120 000 / 1 200.
    expect(vehicle(body, "KM001").money).toMatchObject({ fuelPerKmMinor: 100, costPerKmMinor: 100 });
  });

  it("never counts a superseded reading", async () => {
    expect(vehicle(await usage(director), "KM004").period).toMatchObject({ km: 300, known: true, source: "READINGS" });
  });

  it("falls back to trips with fewer than two readings", async () => {
    expect(vehicle(await usage(director), "KM003").period).toMatchObject({ km: 0, known: true, source: null });
  });

  it("accepts a lower reading with a warning, and then calls the period's km not known", async () => {
    const reply = await reading(technician, "KM002", 49_000, 60_000, { source: "WORK_ORDER" });
    expect(reply.status).toBe(200);
    expect((reply.body as { warnings: string[] }).warnings).toContain("METER_READING_DECREASED");
    const body = await usage(director);
    expect(vehicle(body, "KM002").period).toMatchObject({ km: 0, known: false, source: "READINGS", readingDecreased: true });
    expect(vehicle(body, "KM002").money).toMatchObject({ costPerKmMinor: null, fuelPerKmMinor: null });
    expect(body.km?.period).toEqual({ vehicles: 4, knownVehicles: 2, knownKm: 1500 });
  });

  it("refuses the reading to a role that cannot record one", async () => {
    const reply = await reading(cashier, "KM001", 101_300, 30_000);
    expect(reply.status).toBe(403);
  });

  describe("with Trips off", () => {
    let offDirector: Actor;
    let offTechnician: Actor;
    let truck: string;

    beforeAll(async () => {
      const seeded = await seedWorkspace(ctx.db);
      offDirector = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "DIRECTOR" });
      offTechnician = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "TECHNICIAN", branchIds: [seeded.branch.id] });
      await setModule(ctx.db, seeded.workspace.id, "ACTIVITIES", false);
      await register(offDirector, "KM100");
      truck = asset.KM100!;
    });

    it("lets the workshop record the odometer with a work order, and counts its km", async () => {
      await api.ok(offTechnician.token, "create-work-order", {
        workOrderId: randomUUID(),
        assetId: truck,
        description: "Vidange",
        expectedCostMinor: 0,
      });
      expect((await reading(offTechnician, "KM100", 30_000, 40 * DAY, { source: "WORK_ORDER" })).status).toBe(200);
      expect((await reading(offTechnician, "KM100", 30_800, 60_000, { source: "WORK_ORDER" })).status).toBe(200);
      const body = await usage(offDirector);
      expect(vehicle(body, "KM100").period).toMatchObject({ km: 800, known: true, source: "READINGS" });
      expect(body.trips).toBeNull();
    });

    it("still refuses a reading taken on a trip", async () => {
      const reply = await reading(offTechnician, "KM100", 31_000, 30_000, { activityId: randomUUID() });
      expect(reply.status).toBe(403);
      expect(reply.body).toMatchObject({ error: { code: "MODULE_DISABLED" } });
    });

    it("shows the vehicle's last reading on its page", async () => {
      const reply = await api.get(offTechnician.token, `/v1/assets/${truck}`);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject({ lastReading: { readingType: "ODOMETER", value: 30_800 } });
      expect((await api.get(offTechnician.token, `/v1/assets/${truck}/readings`)).status).toBe(200);
    });
  });
});
