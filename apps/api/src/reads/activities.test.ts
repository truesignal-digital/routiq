import { randomUUID } from "node:crypto";
import {
  activityDetail,
  activityListResponse,
  activitySummary,
  LEDGER_READER_ROLES,
  personListResponse,
  placeListResponse,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { branches, workspaces } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { setModule } from "../test/vendor.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";
import { apiClient, seedActor } from "../test/client.js";
import { addDays, currentBusinessDate, isoWeek } from "./business-date.js";

describe("activity, person and place reads", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let adminToken: string;
  let adminPrincipalId: string;
  let doualaToken: string;
  let doualaBranchId: string;
  let yaoundeBranchId: string;
  let primaryAssetId: string;
  let trailerAssetId: string;
  let yaoundeAssetId: string;
  let driverId: string;
  let openActivityId: string;
  let openSegmentId: string;
  let closedActivityId: string;
  let yaoundeActivityId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const seeded = await seedWorkspace(ctx.db);
    doualaBranchId = seeded.branch.id;

    const [yaounde] = await ctx.db
      .insert(branches)
      .values({
        workspaceId: seeded.workspace.id,
        code: "YDE",
        name: "Yaoundé",
      })
      .returning();
    if (!yaounde) throw new Error("branch insert returned no row");
    yaoundeBranchId = yaounde.id;

    const admin = await seedMember(ctx.db, {
      workspaceId: seeded.workspace.id,
      role: "ADMIN",
      allBranches: true,
    });
    adminPrincipalId = admin.principal.id;
    adminToken = (
      await createSession(ctx.db, {
        workspaceId: seeded.workspace.id,
        principalId: admin.principal.id,
      })
    ).token;

    const doualaMember = await seedMember(ctx.db, {
      workspaceId: seeded.workspace.id,
      role: "ADMIN",
      branchIds: [doualaBranchId],
    });
    doualaToken = (
      await createSession(ctx.db, {
        workspaceId: seeded.workspace.id,
        principalId: doualaMember.principal.id,
      })
    ).token;

    primaryAssetId = await seedAsset(ctx.app, adminToken, {
      assetCode: "ACT-TRACTOR",
    });
    trailerAssetId = await seedAsset(ctx.app, adminToken, {
      assetCode: "ACT-TRAILER",
    });
    yaoundeAssetId = await seedAsset(ctx.app, adminToken, {
      assetCode: "ACT-YDE",
      branchCode: "YDE",
    });

    driverId = randomUUID();
    await command("register-person", {
      personId: driverId,
      displayName: "Abdoulaye Sanda",
      personCode: "DRV-014",
      branchCode: "DLA",
      defaultRole: "DRIVER",
    });

    openActivityId = randomUUID();
    openSegmentId = randomUUID();
    await command("create-activity", {
      activityId: openActivityId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: openSegmentId,
      primaryAssetId,
      startedAt: "2026-07-20T06:00:00Z",
      customerName: "Open Customer",
      clientReference: "OPEN-REF",
      startReading: {
        readingId: randomUUID(),
        readingType: "ODOMETER",
        value: 412_880,
        observedAt: "2026-07-20T06:00:00Z",
      },
      crew: [
        {
          activityPersonId: randomUUID(),
          personId: driverId,
          role: "DRIVER",
        },
      ],
    });

    const doualaPlaceId = randomUUID();
    const edeaPlaceId = randomUUID();
    await command("record-movement-leg", {
      legId: randomUUID(),
      activityId: openActivityId,
      legNo: 2,
      segmentId: openSegmentId,
      origin: { kind: "place", placeId: edeaPlaceId, name: "Edéa" },
      destination: { kind: "text", text: "Kribi customer site" },
      distanceKm: 116,
      loadState: "LADEN",
    });
    await command("record-movement-leg", {
      legId: randomUUID(),
      activityId: openActivityId,
      legNo: 1,
      segmentId: openSegmentId,
      origin: { kind: "place", placeId: doualaPlaceId, name: "Douala" },
      destination: { kind: "place", placeId: edeaPlaceId, name: "Edéa" },
      distanceKm: 68,
      loadState: "LADEN",
    });

    closedActivityId = randomUUID();
    await command("record-haulage-job-sheet", {
      activityId: closedActivityId,
      close: true,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      primarySegmentId: randomUUID(),
      primaryAssetId,
      startedAt: "2026-07-10T06:10:00Z",
      endedAt: "2026-07-11T09:00:00Z",
      customerName: "Brasseries du Cameroun",
      clientReference: "WB-4471",
      description: "Pallet delivery",
      cargoDescription: "28 t boissons palettisées",
      cargoWeightKg: 28_000,
      startReading: {
        readingId: randomUUID(),
        readingType: "ODOMETER",
        value: 410_000,
        observedAt: "2026-07-10T06:10:00Z",
      },
      endReading: {
        readingId: randomUUID(),
        readingType: "ODOMETER",
        value: 411_125,
        observedAt: "2026-07-11T09:00:00Z",
      },
      crew: [
        {
          activityPersonId: randomUUID(),
          personId: driverId,
          role: "DRIVER",
        },
      ],
      extraSegments: [
        {
          segmentId: randomUUID(),
          assetId: trailerAssetId,
          role: "TRAILER",
          startedAt: "2026-07-10T06:10:00Z",
        },
      ],
      legs: [
        {
          legId: randomUUID(),
          legNo: 2,
          origin: { kind: "place", placeId: randomUUID(), name: "Yaoundé" },
          destination: {
            kind: "place",
            placeId: randomUUID(),
            name: "Ngaoundéré",
          },
          distanceKm: 880,
          loadState: "LADEN",
        },
        {
          legId: randomUUID(),
          legNo: 1,
          origin: { kind: "place", placeId: randomUUID(), name: "Douala" },
          destination: { kind: "place", placeId: randomUUID(), name: "Yaoundé" },
          distanceKm: 245,
          loadState: "LADEN",
        },
      ],
      entries: [
        {
          entryId: randomUUID(),
          direction: "REVENUE",
          categoryCode: "FREIGHT_REVENUE",
          amountMinor: 1_850_000,
          economicDate: "2026-07-11",
          paymentMethod: "BANK",
          paymentReference: "VIR-88213",
        },
      ],
    });

    yaoundeActivityId = randomUUID();
    await command("create-activity", {
      activityId: yaoundeActivityId,
      branchCode: "YDE",
      activityTypeCode: "CHARTER",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: yaoundeAssetId,
      startedAt: "2026-07-05T08:00:00Z",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function command(name: string, payload: Record<string, unknown>) {
    const response = await ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        version: 1,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `activity-read-${randomUUID()}`,
          origin: "HUMAN_UI",
        },
        payload,
      },
    });
    if (response.statusCode !== 200) {
      throw new Error(
        `${name} failed: ${response.statusCode} ${response.body}`,
      );
    }
    return response.json();
  }

  async function list(query = "", token = adminToken) {
    const response = await ctx.app.inject({
      method: "GET",
      url: query === "" ? "/v1/activities" : `/v1/activities?${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    return activityListResponse.parse(response.json());
  }

  it("returns activity summaries in started-at descending order", async () => {
    const response = await list();

    expect(response.items.map((item) => item.id)).toEqual([
      openActivityId,
      closedActivityId,
      yaoundeActivityId,
    ]);
    expect(response.nextCursor).toBeNull();
    expect(response.items[0]).toMatchObject({
      activityType: {
        code: "HAULAGE_JOB",
        labelFr: expect.any(String),
        labelEn: expect.any(String),
      },
      status: "OPEN",
      completeness: null,
      completenessCodes: [],
      startedAt: "2026-07-20T06:00:00.000Z",
      endedAt: null,
      customerName: "Open Customer",
      clientReference: "OPEN-REF",
      branchId: doualaBranchId,
      primaryAssetId,
      primaryAssetCode: "ACT-TRACTOR",
      legCount: 2,
      crewCount: 1,
    });
  });

  it("finds a trip by its number, its customer or its vehicle's code", async () => {
    const found = async (search: string) =>
      (await list(`search=${encodeURIComponent(search)}`)).items.map((item) => item.id);
    const [open] = (await list("status=OPEN")).items;
    expect(await found(open!.activityNumber)).toEqual([openActivityId]);
    expect(await found("open cust")).toEqual([openActivityId]);
    expect(await found("act-tractor")).toContain(openActivityId);
    expect(await found("nobody")).toEqual([]);
    expect(await found("%")).toEqual([]);
  });

  it("filters by status, completeness, branch, segment asset, type and dates", async () => {
    expect((await list("status=CLOSED")).items.map((item) => item.id)).toEqual([
      closedActivityId,
    ]);
    expect(
      (await list("completeness=COMPLETE")).items.map((item) => item.id),
    ).toEqual([closedActivityId]);
    expect(
      (await list(`branchId=${yaoundeBranchId}`)).items.map((item) => item.id),
    ).toEqual([yaoundeActivityId]);
    expect(
      (await list(`assetId=${trailerAssetId}`)).items.map((item) => item.id),
    ).toEqual([closedActivityId]);
    expect(
      (await list("activityTypeCode=CHARTER")).items.map((item) => item.id),
    ).toEqual([yaoundeActivityId]);
    expect(
      (
        await list("from=2026-07-09&to=2026-07-11")
      ).items.map((item) => item.id),
    ).toEqual([closedActivityId]);
  });

  it("uses stable keyset pagination for activity-number sorting", async () => {
    const first = await list("sort=activityNumber%3Aasc&limit=1");
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();

    const second = await list(
      `sort=activityNumber%3Aasc&limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`,
    );
    const third = await list(
      `sort=activityNumber%3Aasc&limit=1&cursor=${encodeURIComponent(second.nextCursor!)}`,
    );

    expect(
      [...first.items, ...second.items, ...third.items].map(
        (item) => item.activityNumber,
      ),
    ).toEqual(
      [...first.items, ...second.items, ...third.items]
        .map((item) => item.activityNumber)
        .sort(),
    );
    expect(third.nextCursor).toBeNull();
  });

  it("returns the complete activity detail with ordered child records", async () => {
    const response = await ctx.app.inject({
      method: "GET",
      url: `/v1/activities/${closedActivityId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode).toBe(200);

    const detail = activityDetail.parse(response.json());
    expect(detail).toMatchObject({
      id: closedActivityId,
      activityType: { code: "HAULAGE_JOB" },
      templateCode: "TRUCKING",
      customValues: {
        cargoDescription: "28 t boissons palettisées",
        cargoWeightKg: 28_000,
      },
      status: "CLOSED",
      completeness: "COMPLETE",
      description: "Pallet delivery",
      primaryAssetId,
      primaryAssetCode: "ACT-TRACTOR",
      legCount: 2,
      crewCount: 1,
      // record-expense addresses a branch by code, so the detail has to carry it
      // — an id would leave the mid-trip expense dialog with nothing to send.
      branchCode: "DLA",
    });
    // §3.4 provenance: the detail read is where a record says which command
    // wrote it, so the stamp on the screen has something to name.
    expect(detail.createdByCommandId).not.toBeNull();
    // Who recorded it: a DRIVER closes only their own trips, and the screen
    // offers the close only where it will pass.
    expect(detail.recordedByPrincipalId).toBe(adminPrincipalId);
    expect(Date.parse(detail.createdAt)).not.toBeNaN();
    expect(detail.branchId).toBe(doualaBranchId);
    expect(
      detail.segments.map((segment) => segment.assetCode).sort(),
    ).toEqual(["ACT-TRACTOR", "ACT-TRAILER"].sort());
    // substitute-asset takes its expectedVersion from the outgoing SEGMENT, so a
    // detail read that omitted this would make the dialog unbuildable.
    for (const segment of detail.segments) {
      expect(segment.rowVersion, segment.assetCode).toBeGreaterThanOrEqual(1);
    }
    expect(detail.crew).toEqual([
      {
        personId: driverId,
        displayName: "Abdoulaye Sanda",
        role: "DRIVER",
      },
    ]);
    expect(detail.legs.map((leg) => leg.legNo)).toEqual([1, 2]);
    expect(detail.legs.map((leg) => [leg.originName, leg.destinationName])).toEqual([
      ["Douala", "Yaoundé"],
      ["Yaoundé", "Ngaoundéré"],
    ]);
    expect(detail.readings.map((reading) => reading.value)).toEqual([
      410_000,
      411_125,
    ]);
    // A reading has to name its own meter: the detail lists several assets, and a
    // correction supersedes by id, so neither can be inferred from position.
    for (const reading of detail.readings) {
      expect(reading.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(reading.assetId).toBe(primaryAssetId);
      expect(reading.assetCode).toBe("ACT-TRACTOR");
    }
    expect(new Set(detail.readings.map((reading) => reading.id)).size).toBe(2);
    expect(detail.financialEntries).toEqual([
      expect.objectContaining({
        direction: "REVENUE",
        categoryCode: "FREIGHT_REVENUE",
        // #129: the detail names the category in both languages, as the finance reads do.
        categoryLabelFr: "Recettes de fret",
        categoryLabelEn: "Freight revenue",
        amountMinor: 1_850_000,
        // #412: an Administrateur's own entry above the recording band waits.
        status: "SUBMITTED",
      }),
    ]);
  });

  it("carries the open segment's rowVersion, the version substitute-asset locks on", async () => {
    const response = await ctx.app.inject({
      method: "GET",
      url: `/v1/activities/${openActivityId}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode).toBe(200);

    const detail = activityDetail.parse(response.json());
    const open = detail.segments.find((segment) => segment.endedAt === null);
    expect(open).toMatchObject({ id: openSegmentId, rowVersion: 1 });
  });

  it("enforces branch scope on activity lists and details", async () => {
    expect((await list("", doualaToken)).items.map((item) => item.id)).toEqual([
      openActivityId,
      closedActivityId,
    ]);

    const response = await ctx.app.inject({
      method: "GET",
      url: `/v1/activities/${yaoundeActivityId}`,
      headers: { authorization: `Bearer ${doualaToken}` },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: "REFERENCE_NOT_FOUND" },
    });
  });

  it("lists and filters visible persons without pagination", async () => {
    const response = await ctx.app.inject({
      method: "GET",
      url: `/v1/persons?branchId=${doualaBranchId}&active=true&search=sanda`,
      headers: { authorization: `Bearer ${doualaToken}` },
    });
    expect(response.statusCode).toBe(200);
    expect(personListResponse.parse(response.json())).toEqual({
      items: [
        {
          id: driverId,
          displayName: "Abdoulaye Sanda",
          personCode: "DRV-014",
          defaultRole: "DRIVER",
          branchId: doualaBranchId,
          active: true,
          loginPrincipalId: null,
          login: null,
          phone: null,
          rowVersion: 1,
        },
      ],
    });

    const inactive = await ctx.app.inject({
      method: "GET",
      url: "/v1/persons?active=false",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(personListResponse.parse(inactive.json()).items).toEqual([]);
  });

  it("lists resolved workspace places as id/name pairs", async () => {
    const response = await ctx.app.inject({
      method: "GET",
      url: "/v1/places",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode).toBe(200);
    const names = placeListResponse
      .parse(response.json())
      .items.map((place) => place.name);
    expect(names).toEqual([
      "Douala",
      "Edéa",
      "Ngaoundéré",
      "Yaoundé",
    ]);
  });

  it("rejects malformed list filters and activity ids", async () => {
    const listResponse = await ctx.app.inject({
      method: "GET",
      url: "/v1/activities?status=UNKNOWN",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(listResponse.statusCode).toBe(400);

    const detailResponse = await ctx.app.inject({
      method: "GET",
      url: "/v1/activities/not-a-uuid",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(detailResponse.statusCode).toBe(400);
  });
  /**
   * Isolation proven by running it, not by reading the WHERE clauses. §3.4
   * invariant 1 is absolute, and it is the single promise that lets an operator
   * put real financials into a shared platform (§10) — a review that only reads
   * the query builder cannot tell you a filter was not dropped.
   */
  describe("tenant isolation", () => {
    let strangerToken: string;

    beforeAll(async () => {
      const other = await seedWorkspace(ctx.db);
      const member = await seedMember(ctx.db, {
        workspaceId: other.workspace.id,
        role: "ADMIN",
        allBranches: true,
      });
      strangerToken = (
        await createSession(ctx.db, {
          workspaceId: other.workspace.id,
          principalId: member.principal.id,
        })
      ).token;
    });

    it("shows another tenant none of our jobs", async () => {
      const response = await ctx.app.inject({
        method: "GET",
        url: "/v1/activities",
        headers: { authorization: `Bearer ${strangerToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().items).toEqual([]);
    });

    it("refuses a direct hit on our activity id", async () => {
      const response = await ctx.app.inject({
        method: "GET",
        url: `/v1/activities/${closedActivityId}`,
        headers: { authorization: `Bearer ${strangerToken}` },
      });
      // Knowing the uuid must not be enough.
      expect(response.statusCode).toBe(404);
    });

    it("shows another tenant none of our people or places", async () => {
      const persons = await ctx.app.inject({
        method: "GET",
        url: "/v1/persons",
        headers: { authorization: `Bearer ${strangerToken}` },
      });
      expect(persons.json().items).toEqual([]);

      const places = await ctx.app.inject({
        method: "GET",
        url: "/v1/places",
        headers: { authorization: `Bearer ${strangerToken}` },
      });
      expect(places.json().items).toEqual([]);
    });
  });

});

/** The trip row's route, distance and driver (#44 Trips tab). */
describe("activity list route fields", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let token: string;
  let truck: string;
  let tripId: string;
  let bareId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    const admin = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "ADMIN" });
    token = admin.token;
    truck = await seedAsset(ctx.app, token);

    const person = async (displayName: string) => {
      const personId = randomUUID();
      await api.ok(token, "register-person", { personId, displayName, branchCode: "DLA" });
      return personId;
    };
    const conductor = await person("Aaron");
    const firstDriver = await person("Zacharie");
    const relief = await person("Alain");

    tripId = randomUUID();
    await api.ok(token, "create-activity", {
      activityId: tripId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: truck,
      startedAt: "2026-08-01T05:00:00Z",
      crew: [
        { activityPersonId: randomUUID(), personId: conductor, role: "CONDUCTOR" },
        { activityPersonId: randomUUID(), personId: firstDriver, role: "DRIVER" },
        { activityPersonId: randomUUID(), personId: relief, role: "DRIVER" },
      ],
    });
    const leg = (legNo: number, origin: object, destination: object, distanceKm?: number) =>
      api.ok(token, "record-movement-leg", {
        legId: randomUUID(),
        activityId: tripId,
        legNo,
        origin,
        destination,
        ...(distanceKm === undefined ? {} : { distanceKm }),
      });
    // Recorded out of order: the row reads by leg number, not by insertion.
    await leg(2, { kind: "text", text: "Edéa" }, { kind: "place", placeId: randomUUID(), name: "Yaoundé" }, 180);
    await leg(1, { kind: "place", placeId: randomUUID(), name: "Douala" }, { kind: "text", text: "Edéa" }, 60);
    await leg(3, { kind: "text", text: "Yaoundé" }, { kind: "text", text: "Obala" });

    bareId = randomUUID();
    await api.ok(token, "create-activity", {
      activityId: bareId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: truck,
      startedAt: "2026-07-01T05:00:00Z",
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("names the route end to end, sums the kilometres and names the first driver", async () => {
    const list = activityListResponse.parse(
      (await api.get(token, `/v1/activities?assetId=${truck}`)).body,
    );
    // Both drivers joined in one command, so the name decides; the
    // conductor is not a driver whatever their name.
    expect(list.items.find((item) => item.id === tripId)).toMatchObject({
      originName: "Douala",
      destinationName: "Obala",
      distanceKm: 240,
      driverName: "Alain",
      legCount: 3,
    });
    expect(list.items.find((item) => item.id === bareId)).toMatchObject({
      originName: null,
      destinationName: null,
      distanceKm: null,
      driverName: null,
    });

    const detail = activityDetail.parse((await api.get(token, `/v1/activities/${tripId}`)).body);
    expect(detail).toMatchObject({
      originName: "Douala",
      destinationName: "Obala",
      distanceKm: 240,
      driverName: "Alain",
    });
  });
});

/**
 * #103: every role reads the trip, only the roles that read the books see its
 * money, and nobody does with FINANCE off.
 */
describe("activity detail ledger gate", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let adminToken: string;
  let tripId: string;
  let entryId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    adminToken = (await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" })).token;
    const truck = await seedAsset(ctx.app, adminToken);

    tripId = randomUUID();
    await api.ok(adminToken, "create-activity", {
      activityId: tripId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: truck,
      startedAt: "2026-08-01T05:00:00Z",
    });
    entryId = randomUUID();
    await api.ok(adminToken, "record-expense", {
      entryId,
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: "2026-08-01",
      amountMinor: 45_000,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, activityId: tripId, amountMinor: 45_000 }],
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function detailAs(token: string) {
    const response = await api.get(token, `/v1/activities/${tripId}`);
    expect(response.status).toBe(200);
    return activityDetail.parse(response.body);
  }

  it("shows the trip's entries to every role that reads the books", async () => {
    for (const role of LEDGER_READER_ROLES) {
      const { token } = await seedActor(ctx.db, { workspaceId, role });
      const detail = await detailAs(token);
      expect({ role, entries: detail.financialEntries }).toEqual({
        role,
        entries: [expect.objectContaining({ entryId, amountMinor: 45_000 })],
      });
    }
  });

  it("gives the workshop the trip without its money", async () => {
    const { token } = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    const detail = await detailAs(token);
    expect(detail.id).toBe(tripId);
    expect(detail.financialEntries).toBeNull();
  });

  it("gives nobody the money with FINANCE off", async () => {
    await setModule(ctx.db, workspaceId, "FINANCE", false);
    try {
      for (const role of ["ADMIN", "FINANCE", "TECHNICIAN"] as const) {
        const { token } = await seedActor(ctx.db, { workspaceId, role });
        const detail = await detailAs(token);
        expect({ role, entries: detail.financialEntries }).toEqual({ role, entries: null });
      }
    } finally {
      await setModule(ctx.db, workspaceId, "FINANCE", true);
    }
  });
});

/**
 * #511: a picked date is a day in the workspace's zone, the same days the
 * summary counts "this week" in. Zones without DST, so the offsets hold all year.
 */
describe("activity date filters follow the workspace's days", () => {
  const ZONES = [
    { timezone: "Africa/Douala", offsetHours: 1 },
    { timezone: "Pacific/Kiritimati", offsetHours: 14 },
    { timezone: "Pacific/Pago_Pago", offsetHours: -11 },
  ] as const;

  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
  });

  afterAll(async () => {
    await ctx.close();
  });

  /** The instant of a wall-clock time in a zone `offsetHours` from UTC. */
  function localInstant(date: string, time: string, offsetHours: number): string {
    const [year, month, day] = date.split("-").map(Number);
    const [hour, minute] = time.split(":").map(Number);
    return new Date(
      Date.UTC(year!, month! - 1, day!, hour!, minute!) - offsetHours * 3_600_000,
    ).toISOString();
  }

  function days(from?: string, to?: string): string {
    return [
      from === undefined ? undefined : `from=${from}`,
      to === undefined ? undefined : `to=${to}`,
    ]
      .filter((part) => part !== undefined)
      .join("&");
  }

  async function zonedWorkspace(timezone: string) {
    const seeded = await seedWorkspace(ctx.db);
    await ctx.db
      .update(workspaces)
      .set({ timezone })
      .where(eq(workspaces.id, seeded.workspace.id));
    const admin = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "ADMIN" });

    // A vehicle per trip: a vehicle carries one open trip at a time. The
    // customer name labels the trip, so a failure reads as names, not ids.
    async function trip(label: string, startedAt: string) {
      await api.ok(admin.token, "create-activity", {
        activityId: randomUUID(),
        branchCode: "DLA",
        activityTypeCode: "HAULAGE_JOB",
        templateCode: "TRUCKING",
        primarySegmentId: randomUUID(),
        primaryAssetId: await seedAsset(ctx.app, admin.token, {
          assetCode: `TZ-${randomUUID().slice(0, 8)}`,
        }),
        startedAt,
        customerName: label,
      });
    }

    async function listed(query: string) {
      const response = await api.get(admin.token, `/v1/activities?${query}`);
      expect(response.status).toBe(200);
      return activityListResponse.parse(response.body).items.map((item) => item.customerName);
    }

    async function summary() {
      const response = await api.get(admin.token, "/v1/activities/summary");
      expect(response.status).toBe(200);
      return activitySummary.parse(response.body);
    }

    return { trip, listed, summary };
  }

  it.each(ZONES)(
    "keeps trips near local midnight on their local day in $timezone",
    async ({ timezone, offsetHours }) => {
      const ws = await zonedWorkspace(timezone);
      await ws.trip("sun 23:30", localInstant("2026-07-12", "23:30", offsetHours));
      await ws.trip("mon 00:30", localInstant("2026-07-13", "00:30", offsetHours));
      await ws.trip("mon 23:30", localInstant("2026-07-13", "23:30", offsetHours));
      await ws.trip("tue 00:30", localInstant("2026-07-14", "00:30", offsetHours));

      expect(await ws.listed(days("2026-07-13", "2026-07-13"))).toEqual(["mon 23:30", "mon 00:30"]);
      expect(await ws.listed(days("2026-07-12", "2026-07-12"))).toEqual(["sun 23:30"]);
      expect(await ws.listed(days("2026-07-14"))).toEqual(["tue 00:30"]);
      expect(await ws.listed(days(undefined, "2026-07-12"))).toEqual(["sun 23:30"]);
      expect(await ws.listed(days("2026-07-12", "2026-07-14"))).toEqual([
        "tue 00:30",
        "mon 23:30",
        "mon 00:30",
        "sun 23:30",
      ]);
    },
  );

  it("lists exactly the trips the summary counts this week", async () => {
    const { timezone, offsetHours } = ZONES[1];
    const ws = await zonedWorkspace(timezone);
    const week = isoWeek(currentBusinessDate(new Date(), timezone));
    await ws.trip("before", localInstant(addDays(week.from, -1), "23:30", offsetHours));
    await ws.trip("first", localInstant(week.from, "00:30", offsetHours));
    await ws.trip("last", localInstant(week.to, "23:30", offsetHours));
    await ws.trip("after", localInstant(addDays(week.to, 1), "00:30", offsetHours));

    const summary = await ws.summary();
    expect(summary.week).toEqual(week);
    expect(summary.thisWeek).toBe(2);
    expect(await ws.listed(days(week.from, week.to))).toEqual(["last", "first"]);
  });

  it("takes calendar dates only, from no later than to", async () => {
    const seeded = await seedWorkspace(ctx.db);
    const { token } = await seedActor(ctx.db, { workspaceId: seeded.workspace.id, role: "ADMIN" });
    for (const query of [
      "from=2026-07-13T00%3A00%3A00.000Z",
      "to=2026-07-13T23%3A59%3A59.999Z",
      "from=2026-02-30",
      "from=2026-07-14&to=2026-07-13",
    ]) {
      const response = await api.get(token, `/v1/activities?${query}`);
      expect({ query, status: response.status }).toEqual({ query, status: 400 });
    }
  });
});
