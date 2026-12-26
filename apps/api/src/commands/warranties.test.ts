import { randomUUID } from "node:crypto";
import {
  assetWarrantiesReadResponse,
  vehicleHistoryResponse,
  type AssetWarrantyRead,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { Db } from "../db/client.js";
import * as schema from "../db/schema.js";
import { branches, sourceArtifacts } from "../db/schema.js";
import { currentBusinessDate } from "../reads/business-date.js";
import { warrantyStateOn } from "../reads/warranties.js";
import { buildServer } from "../server.js";
import type { ObjectStorage } from "../storage/types.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const DAY_MS = 86_400_000;
/** A calendar day, `days` from today, as the workspace counts days. */
const day = (days: number) => currentBusinessDate(new Date(Date.now() + days * DAY_MS), "Africa/Douala");

describe("vehicle warranties (#767)", () => {
  let ownerPool: pg.Pool;
  let runtimePool: pg.Pool;
  let db: Db;
  let app: ReturnType<typeof buildServer>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let admin: Actor;
  let technician: Actor;
  let counter: Actor;
  let otherBranch: Actor;
  let supplierId: string;
  let assetId: string;

  const storage = {
    presignPut: vi.fn(async () => "https://storage.test/put"),
    presignGet: vi.fn(async (key: string) => `https://storage.test/get/${key}`),
    getObject: vi.fn(async () => null),
    putObject: vi.fn(async () => undefined),
  } satisfies ObjectStorage;

  beforeAll(async () => {
    const ownerUrl = inject("databaseUrl");
    ownerPool = new pg.Pool({ connectionString: ownerUrl });
    db = drizzle(ownerPool, { schema }) as unknown as Db;
    const runtimeUrl = new URL(ownerUrl);
    runtimeUrl.username = "routiq_app";
    runtimeUrl.password = "routiq_app";
    runtimePool = new pg.Pool({ connectionString: runtimeUrl.toString() });
    app = buildServer({
      db: drizzle(runtimePool, { schema }) as unknown as Db,
      authDb: db,
      storage,
      logger: false,
    });
    await app.ready();
    api = apiClient(app);

    const seeded = await seedWorkspace(db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning();
    admin = await seedActor(db, { workspaceId, role: "ADMIN" });
    technician = await seedActor(db, { workspaceId, role: "TECHNICIAN", branchIds: [seeded.branch.id] });
    counter = await seedActor(db, { workspaceId, role: "CASHIER", branchIds: [seeded.branch.id] });
    otherBranch = await seedActor(db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    supplierId = randomUUID();
    await api.ok(admin.token, "register-supplier", { supplierId, kind: "GARAGE", displayName: "Garage du Wouri" });
  });

  beforeEach(async () => {
    assetId = await seedAsset(app, admin.token, { branchCode: "DLA" });
  });

  afterAll(async () => {
    await app?.close();
    await runtimePool?.end();
    await ownerPool?.end();
  });

  const terms = (overrides: Record<string, unknown> = {}) => ({
    warrantyId: randomUUID(),
    assetId,
    startDate: day(-100),
    endDate: day(100),
    supplierId,
    ...overrides,
  });

  async function record(overrides: Record<string, unknown> = {}, envelope: Record<string, unknown> = {}) {
    const payload = terms(overrides);
    await api.ok(admin.token, "record-warranty", payload, envelope);
    return payload.warrantyId as string;
  }

  async function odometer(value: number, daysAgo = 0, overrides: Record<string, unknown> = {}) {
    const readingId = randomUUID();
    await api.ok(admin.token, "record-meter-reading", {
      readingId,
      assetId,
      readingType: "ODOMETER",
      value,
      observedAt: new Date(Date.now() - daysAgo * DAY_MS - 60_000).toISOString(),
      ...overrides,
    });
    return readingId;
  }

  async function upload(): Promise<string> {
    const id = randomUUID();
    const sha = id.replaceAll("-", "");
    await db.insert(sourceArtifacts).values({
      id,
      workspaceId,
      storageKey: `ws/${workspaceId}/finalized-artifacts/${id}/${sha}`,
      sha256: sha,
      mimeType: "application/pdf",
      sizeBytes: 2_048n,
      originalFileName: "garantie.pdf",
      uploadedByPrincipalId: admin.principalId,
    });
    return id;
  }

  const url = () => `/v1/assets/${assetId}/warranties`;
  async function warranties(token = admin.token): Promise<AssetWarrantyRead[]> {
    const reply = await api.get(token, url());
    expect(reply.status).toBe(200);
    return assetWarrantiesReadResponse.parse(reply.body).warranties;
  }
  async function one(id: string): Promise<AssetWarrantyRead> {
    const found = (await warranties()).find((warranty) => warranty.id === id);
    expect(found).toBeDefined();
    return found!;
  }

  describe("where a warranty stands", () => {
    const cover = { startDate: "2026-01-01", endDate: "2027-12-31", kmLimit: 100_000, endReason: null };

    it("counts the first day, the last day and the exact km limit as covered", () => {
      expect(warrantyStateOn(cover, "2025-12-31", 80_000)).toBe("NOT_STARTED");
      expect(warrantyStateOn(cover, "2026-01-01", 80_000)).toBe("IN_FORCE");
      expect(warrantyStateOn(cover, "2027-12-31", 100_000)).toBe("IN_FORCE");
      expect(warrantyStateOn(cover, "2028-01-01", 80_000)).toBe("EXPIRED");
      expect(warrantyStateOn(cover, "2026-06-01", 100_001)).toBe("KM_PASSED");
    });

    it("judges by the dates alone without a km limit or without a reading", () => {
      expect(warrantyStateOn({ ...cover, kmLimit: null }, "2026-06-01", 900_000)).toBe("IN_FORCE");
      expect(warrantyStateOn(cover, "2026-06-01", null)).toBe("IN_FORCE");
    });

    it("is in force at 80 000 km and not at 101 000 km, for a 100 000 km limit", async () => {
      const id = await record({ kmLimit: 100_000 });
      await odometer(80_000, 2);
      expect(await one(id)).toMatchObject({ state: "IN_FORCE", kmUnknown: false });
      await odometer(101_000, 1);
      expect((await one(id)).state).toBe("KM_PASSED");
    });

    it("ignores a reading that a correction replaced", async () => {
      const id = await record({ kmLimit: 100_000 });
      const wrong = await odometer(150_000, 1);
      expect((await one(id)).state).toBe("KM_PASSED");
      await odometer(50_000, 1, { supersedesReadingId: wrong, supersedeReason: "Faute de frappe" });
      expect((await one(id)).state).toBe("IN_FORCE");
    });

    it("says the km are not known when there is a limit and no reading", async () => {
      const id = await record({ kmLimit: 100_000 });
      const dated = await record();
      expect(await one(id)).toMatchObject({ state: "IN_FORCE", kmUnknown: true });
      expect((await one(dated)).kmUnknown).toBe(false);
      const over = await record({ kmLimit: 100_000, endDate: day(-1) });
      expect(await one(over)).toMatchObject({ state: "EXPIRED", kmUnknown: false });
    });

    it("covers its last day", async () => {
      expect((await one(await record({ endDate: day(0) }))).state).toBe("IN_FORCE");
      expect((await one(await record({ endDate: day(-1) }))).state).toBe("EXPIRED");
    });
  });

  it("keeps several warranties on one vehicle, and answers none with an empty list", async () => {
    expect(await warranties()).toEqual([]);
    const engine = await record({ endDate: day(300), note: "Moteur" });
    const body = await record({ endDate: day(30), note: "Carrosserie" });
    expect(await warranties()).toMatchObject([
      { id: engine, note: "Moteur", state: "IN_FORCE", supplier: { id: supplierId, name: "Garage du Wouri" } },
      { id: body, note: "Carrosserie", state: "IN_FORCE" },
    ]);
  });

  describe("a correction", () => {
    it("replaces the warranty and leaves the original as it was", async () => {
      const original = await record({ endDate: day(-10), kmLimit: 50_000 });
      const corrected = await record({ endDate: day(200), supersedesWarrantyId: original });
      const [latest, first] = await warranties();
      expect(latest).toMatchObject({
        id: corrected,
        state: "IN_FORCE",
        kmLimit: null,
        supersedesWarrantyId: original,
        supersededByWarrantyId: null,
      });
      expect(first).toMatchObject({
        id: original,
        state: null,
        endDate: day(-10),
        kmLimit: 50_000,
        supersededByWarrantyId: corrected,
      });
    });

    it("is refused on a version that was already replaced", async () => {
      const original = await record();
      const corrected = await record({ supersedesWarrantyId: original });
      const again = await api.send(admin.token, "record-warranty", terms({ supersedesWarrantyId: original }));
      expect(again.status).toBe(409);
      expect(again.body.error).toMatchObject({ code: "WARRANTY_NOT_CURRENT" });
      expect((await one(corrected)).state).toBe("IN_FORCE");
    });

    it("is refused for another vehicle's warranty", async () => {
      const elsewhere = await record();
      assetId = await seedAsset(app, admin.token, { branchCode: "DLA" });
      const reply = await api.send(admin.token, "record-warranty", terms({ supersedesWarrantyId: elsewhere }));
      expect(reply.status).toBe(422);
      expect(reply.body.error).toMatchObject({
        code: "REFERENCE_NOT_FOUND",
        metadata: { referenceType: "warranty" },
      });
    });

    it("keeps an archived supplier, and refuses to choose one", async () => {
      const gone = randomUUID();
      await api.ok(admin.token, "register-supplier", { supplierId: gone, kind: "GARAGE", displayName: `Garage fermé ${gone.slice(0, 6)}` });
      const original = await record({ supplierId: gone });
      await db.update(schema.parties).set({ active: false }).where(eq(schema.parties.id, gone));
      await record({ supplierId: gone, supersedesWarrantyId: original });
      const fresh = await api.send(admin.token, "record-warranty", terms({ supplierId: gone }));
      expect(fresh.status).toBe(422);
      expect(fresh.body.error).toMatchObject({ metadata: { referenceType: "supplier" } });
    });
  });

  const end = (endsWarrantyId: string) => ({
    warrantyId: randomUUID(),
    assetId,
    endsWarrantyId,
    reason: "Refusée par le garage",
  });

  describe("an early end", () => {
    it("keeps the terms, gives the reason and stops the cover", async () => {
      const original = await record({ kmLimit: 100_000, note: "Moteur" });
      const payload = end(original);
      await api.ok(admin.token, "end-warranty", payload);
      expect(await one(payload.warrantyId)).toMatchObject({
        state: "ENDED",
        endReason: "Refusée par le garage",
        endDate: day(100),
        kmLimit: 100_000,
        note: "Moteur",
        supersedesWarrantyId: original,
      });
      expect((await one(original)).state).toBeNull();
    });

    it("is final: no second end and no correction after it", async () => {
      const payload = end(await record());
      await api.ok(admin.token, "end-warranty", payload);
      const twice = await api.send(admin.token, "end-warranty", end(payload.warrantyId));
      const correction = await api.send(
        admin.token,
        "record-warranty",
        terms({ supersedesWarrantyId: payload.warrantyId }),
      );
      for (const reply of [twice, correction]) {
        expect(reply.status).toBe(409);
        expect(reply.body.error).toMatchObject({ code: "WARRANTY_NOT_CURRENT" });
      }
    });
  });

  it.each([
    ["two corrections", "record-warranty"],
    ["a correction and an end", "end-warranty"],
  ])("lets only one of %s sent together through", async (_, name) => {
    const original = await record();
    const correct = () => terms({ supersedesWarrantyId: original });
    const replies = await Promise.all([
      api.send(admin.token, "record-warranty", correct()),
      api.send(admin.token, name, name === "end-warranty" ? end(original) : correct()),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    expect(replies.find((reply) => reply.status === 409)!.body.error).toMatchObject({ code: "WARRANTY_NOT_CURRENT" });
    expect(await warranties()).toHaveLength(2);
  });

  it("records a repeated send once", async () => {
    const payload = terms();
    const envelope = { commandId: randomUUID(), idempotencyKey: `test-${randomUUID()}` };
    await api.ok(admin.token, "record-warranty", payload, envelope);
    const again = await api.ok(admin.token, "record-warranty", payload, envelope);
    expect(again).toMatchObject({ recordId: payload.warrantyId, idempotentReplay: true });
    expect(await warranties()).toHaveLength(1);
  });

  it("does not exist for another company", async () => {
    const paper = await upload();
    const id = await record({}, { sourceArtifactIds: [paper] });
    const stranger = await seedActor(db, { workspaceId: (await seedWorkspace(db)).workspace.id, role: "ADMIN" });
    storage.presignGet.mockClear();
    expect((await api.get(stranger.token, url())).status).toBe(404);
    expect((await api.get(stranger.token, `${url()}/${id}/artifacts/${paper}/download-url`)).status).toBe(404);
    expect(storage.presignGet).not.toHaveBeenCalled();
    for (const reply of [
      await api.send(stranger.token, "record-warranty", terms({ supersedesWarrantyId: id })),
      await api.send(stranger.token, "end-warranty", end(id)),
    ]) {
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
    }

    const theirVehicle = await seedAsset(app, stranger.token, { branchCode: "DLA" });
    const theirSupplier = randomUUID();
    await api.ok(stranger.token, "register-supplier", { supplierId: theirSupplier, kind: "GARAGE", displayName: "Garage du Nord" });
    for (const reply of [
      await api.send(stranger.token, "record-warranty", terms({ assetId: theirVehicle, supplierId: theirSupplier, supersedesWarrantyId: id })),
      await api.send(stranger.token, "end-warranty", { ...end(id), assetId: theirVehicle }),
    ]) {
      expect(reply.status).toBe(422);
      expect(reply.body.error).toMatchObject({ code: "REFERENCE_NOT_FOUND", metadata: { referenceType: "warranty" } });
    }
    expect((await warranties()).map((warranty) => warranty.id)).toEqual([id]);
    expect((await one(id)).state).toBe("IN_FORCE");
  });

  it("gives a correction its new paper, and leaves the old one on the version it came with", async () => {
    const [first, second] = [await upload(), await upload()];
    const original = await record({}, { sourceArtifactIds: [first] });
    const corrected = await record({ supersedesWarrantyId: original }, { sourceArtifactIds: [second] });
    const status = async (id: string, artifactId: string) =>
      (await api.get(admin.token, `${url()}/${id}/artifacts/${artifactId}/download-url`)).status;
    expect((await one(original)).artifacts.map((file) => file.artifactId)).toEqual([first]);
    expect((await one(corrected)).artifacts.map((file) => file.artifactId)).toEqual([second]);
    expect(await status(original, first)).toBe(200);
    expect(await status(corrected, second)).toBe(200);
    expect(await status(corrected, first)).toBe(404);
    expect(await status(original, second)).toBe(404);
  });

  it("carries its paper through a correction and an end, and downloads it", async () => {
    const paper = await upload();
    const original = await record({}, { sourceArtifactIds: [paper] });
    const corrected = await record({ supersedesWarrantyId: original });
    const ended = randomUUID();
    await api.ok(admin.token, "end-warranty", {
      warrantyId: ended,
      assetId,
      endsWarrantyId: corrected,
      reason: "Contrat résilié",
    });
    const bare = await record();
    const download = (id: string, artifactId = paper) => `${url()}/${id}/artifacts/${artifactId}/download-url`;

    for (const id of [original, corrected, ended]) {
      expect((await one(id)).artifacts).toMatchObject([{ artifactId: paper, originalFileName: "garantie.pdf" }]);
      const reply = await api.get(technician.token, download(id));
      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ url: expect.stringContaining(`finalized-artifacts/${paper}/`) });
    }
    expect((await one(bare)).artifacts).toEqual([]);

    storage.presignGet.mockClear();
    expect((await api.get(admin.token, download(bare))).status).toBe(404);
    expect((await api.get(admin.token, download(original, randomUUID()))).status).toBe(404);
    expect((await api.get(otherBranch.token, download(original))).status).toBe(404);
    expect((await api.get(counter.token, download(original))).status).toBe(403);
    expect(storage.presignGet).not.toHaveBeenCalled();
  });

  it("raises no notice about an expiring document", async () => {
    await record({ endDate: day(3) }, { sourceArtifactIds: [await upload()] });
    const reply = await api.get(admin.token, `/v1/assets/${assetId}/attention`);
    const codes = (reply.body as { items: Array<{ code: string }> }).items.map((item) => item.code);
    expect(codes.filter((code) => code.startsWith("DOCUMENT_EXPIR"))).toEqual([]);
  });

  it("is for the vehicle's branch, and never for the counter", async () => {
    const id = await record();
    expect((await warranties(technician.token)).map((warranty) => warranty.id)).toEqual([id]);
    expect((await api.get(counter.token, url())).status).toBe(403);
    expect((await api.get(otherBranch.token, url())).status).toBe(404);
    expect((await api.send(otherBranch.token, "record-warranty", terms())).status).toBe(403);
    expect((await api.send(technician.token, "record-warranty", terms())).status).toBe(403);
  });

  it("stays on the vehicle with Documents off", async () => {
    const id = await record();
    await setModule(db, workspaceId, "DOCUMENTS", false);
    try {
      expect((await warranties()).map((warranty) => warranty.id)).toEqual([id]);
      expect(await timeline(admin.token)).toContain("warranty.recorded");
    } finally {
      await setModule(db, workspaceId, "DOCUMENTS", true);
    }
  });

  async function timeline(token: string): Promise<string[]> {
    const reply = await api.get(token, `/v1/assets/${assetId}/history?limit=100`);
    return vehicleHistoryResponse.parse(reply.body).items.map((item) => item.eventType);
  }

  it("tells its story on the vehicle and on its own history", async () => {
    const original = await record({ kmLimit: 90_000 });
    const corrected = await record({ supersedesWarrantyId: original, note: "Moteur" });
    const ended = randomUUID();
    await api.ok(admin.token, "end-warranty", {
      warrantyId: ended,
      assetId,
      endsWarrantyId: corrected,
      reason: "Contrat résilié",
    });
    const reply = await api.get(admin.token, `/v1/assets/${assetId}/history?limit=100&kind=LIFECYCLE`);
    const items = vehicleHistoryResponse.parse(reply.body).items.filter((item) => item.eventType.startsWith("warranty."));
    expect(items).toMatchObject([
      { eventType: "warranty.ended", subject: { id: ended }, note: "Contrat résilié" },
      { eventType: "warranty.corrected", subject: { id: corrected } },
      {
        eventType: "warranty.recorded",
        subject: { id: original },
        params: { supplierName: "Garage du Wouri", endDate: day(100), kmLimit: 90_000 },
      },
    ]);
    expect((await timeline(counter.token)).filter((type) => type.startsWith("warranty."))).toEqual([]);

    const own = `/v1/history/vehicle_warranty/${original}`;
    expect((await api.get(technician.token, own)).status).toBe(200);
    for (const actor of [counter, otherBranch]) expect((await api.get(actor.token, own)).status).toBe(404);
  });

  it("is refused on a vehicle that was retired", async () => {
    await db.update(schema.assets).set({ lifecycleStatus: "RETIRED" }).where(eq(schema.assets.id, assetId));
    const reply = await api.send(admin.token, "record-warranty", terms());
    expect(reply.body.error).toMatchObject({ code: "ASSET_NOT_OPERATIONAL" });
  });
});
