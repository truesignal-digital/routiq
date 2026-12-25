import { randomUUID } from "node:crypto";
import {
  assetFinanceResponse,
  historyListResponse,
  vehicleHistoryResponse,
  vehicleStoriesResponse,
  type VehicleStory,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, operationalIssues, sourceArtifacts } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const PARTS = 9_200;
const LABOUR = 25_000;

/**
 * One brake problem from its report to the return to the road, beside a trip
 * with its fuel, a document and a loose expense: each is one story, read by
 * every role that sees it differently.
 */
describe("GET /v1/assets/:assetId/stories", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let cashier: Actor;
  let technician: Actor;
  let driver: Actor;
  let yaounde: Actor;
  let doualaDriver: Actor;
  let truck: string;
  const issueId = randomUUID();
  const workOrderId = randomUUID();
  const filter = randomUUID();
  const movementId = randomUUID();
  const picture = randomUUID();
  const receipt = randomUUID();
  const tripId = randomUUID();
  const supplierId = randomUUID();
  const brakes = `operational_issue:${issueId}`;

  async function file(id: string, by: Actor) {
    await ctx.db.insert(sourceArtifacts).values({
      id,
      workspaceId,
      storageKey: `ws/${workspaceId}/finalized-artifacts/${id}/${id}`,
      sha256: id,
      mimeType: "image/jpeg",
      sizeBytes: 2_048n,
      originalFileName: "photo.jpg",
      uploadedByPrincipalId: by.principalId,
    });
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const [yde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR", displayName: "Awa" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE", displayName: "Boris" });
    cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER", displayName: "Carine" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Hervé" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER", displayName: "Sali" });
    yaounde = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [yde!.id] });
    doualaDriver = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [seeded.branch.id] });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH001" });

    await api.ok(director.token, "create-inventory-item", { id: filter, name: "Filtre à huile", unit: "PIECE" });
    await api.ok(director.token, "record-opening-stock", {
      movementId: randomUUID(),
      itemId: filter,
      branchCode: "DLA",
      quantity: 10,
      unitPriceMinor: PARTS / 2,
      economicDate: "2026-08-01",
    });

    await file(picture, driver);
    await api.ok(
      driver.token,
      "report-issue",
      { issueId, assetId: truck, description: "Fuite de frein", safetyCritical: true },
      { sourceArtifactIds: [picture] },
    );
    const order = await api.ok(director.token, "create-work-order", {
      workOrderId,
      assetId: truck,
      issueId,
      description: "Refaire le frein",
      expectedCostMinor: LABOUR,
    });
    await api.ok(technician.token, "issue-stock", {
      movementId,
      entryId: randomUUID(),
      itemId: filter,
      quantity: 2,
      economicDate: "2026-08-02",
      workOrderId,
    });
    await file(receipt, technician);
    await api.ok(
      technician.token,
      "complete-work-order",
      {
        workOrderId,
        summary: "Frein refait",
        costOutcome: "LINES",
        costLines: [
          {
            entryId: randomUUID(),
            categoryCode: "REPAIRS",
            amountMinor: LABOUR,
            economicDate: "2026-08-02",
            evidenceArtifactIds: [receipt],
          },
        ],
      },
      { expectedVersion: order.rowVersion, sourceArtifactIds: [receipt] },
      2,
    );
    await api.ok(director.token, "release-asset-to-service", { assetId: truck, workOrderId, note: "Essai fait" });

    await api.ok(director.token, "create-activity", {
      activityId: tripId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: truck,
      startedAt: "2026-08-03T05:00:00Z",
      customerName: "Cimencam",
    });
    await api.ok(director.token, "record-movement-leg", {
      legId: randomUUID(),
      activityId: tripId,
      legNo: 1,
      origin: { kind: "text", text: "Douala" },
      destination: { kind: "text", text: "Edéa" },
      distanceKm: 62,
    });
    await api.ok(director.token, "record-expense", {
      entryId: randomUUID(),
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: "2026-08-03",
      amountMinor: 30_000,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, activityId: tripId, amountMinor: 30_000 }],
    });
    await api.ok(director.token, "add-or-renew-document", {
      documentId: randomUUID(),
      assetId: truck,
      documentTypeCode: "INSURANCE",
      documentNumber: "POL-118",
      expiresAt: "2026-12-31",
    });
    await api.ok(director.token, "record-expense", {
      entryId: randomUUID(),
      branchCode: "DLA",
      categoryCode: "REPAIRS",
      economicDate: "2026-08-04",
      amountMinor: 5_000,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, amountMinor: 5_000 }],
    });
    await api.ok(director.token, "register-supplier", { supplierId, displayName: "Garage du Port", kind: "GARAGE" });
  }, 60_000);

  afterAll(async () => {
    await ctx?.close();
  });

  async function stories(actor: Actor, query = "") {
    const response = await api.get(actor.token, `/v1/assets/${truck}/stories?limit=50${query}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return vehicleStoriesResponse.parse(response.body);
  }

  async function linesOf(actor: Actor, story: string) {
    const response = await api.get(actor.token, `/v1/assets/${truck}/history?limit=100&story=${story}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return vehicleHistoryResponse.parse(response.body).items;
  }

  const find = (items: readonly VehicleStory[], id: string) => items.find((story) => story.id === id);

  it("tells a problem, its repair, its parts, its cost and the return to the road as one story", async () => {
    const story = find((await stories(director)).items, brakes);
    expect(story).toMatchObject({
      kind: "MAINTENANCE",
      state: "BACK_ON_ROAD",
      offRoad: false,
      spentMinor: LABOUR + PARTS,
      earnedMinor: null,
      currency: "XAF",
      params: { description: "Fuite de frein", safetyCritical: true },
      last: { eventType: "work_order.asset_released", actor: { displayName: "Awa" } },
    });
    const lines = await linesOf(director, brakes);
    expect(lines).toHaveLength(story!.lineCount);
    // The cost and the part are dated 2 August; the rest happened when it was recorded.
    expect(lines.map((line) => line.eventType)).toEqual([
      "work_order.asset_released",
      "work_order.completed",
      "work_order.created",
      "operational_issue.reported",
      "financial_entry.posted",
      "stock_movement.issued",
    ]);
    expect(story).toMatchObject({
      startedOn: "2026-08-02",
      opening: { eventType: "operational_issue.reported", actor: { displayName: "Sali" } },
      handledBy: { displayName: "Hervé" },
    });
  });

  it("puts the part on its own line, with its store, and its value where the reader may see it", async () => {
    for (const [actor, amountMinor] of [
      [director, PARTS],
      [technician, null],
    ] as const) {
      const [part] = (await linesOf(actor, brakes)).filter((line) => line.kind === "STOCK");
      expect(part).toMatchObject({
        eventType: "stock_movement.issued",
        amountMinor,
        params: { itemName: "Filtre à huile", quantity: 2, unit: "PIECE", branchName: "Douala" },
        actor: { displayName: "Hervé" },
      });
    }
  });

  it("keeps out of the lines, the counts, the sums and the people what a role may not see", async () => {
    const seen = {
      driver: find((await stories(driver)).items, brakes)!,
      cashier: find((await stories(cashier)).items, brakes)!,
      technician: find((await stories(technician)).items, brakes)!,
      finance: find((await stories(finance)).items, brakes)!,
    };
    expect(seen.finance.spentMinor).toBe(LABOUR + PARTS);
    expect(seen.driver).toMatchObject({ spentMinor: null, earnedMinor: null, currency: null });
    expect(seen.technician).toMatchObject({ spentMinor: null, currency: null });

    for (const [actor, story] of [
      [driver, seen.driver],
      [cashier, seen.cashier],
      [technician, seen.technician],
      [finance, seen.finance],
    ] as const) {
      expect(await linesOf(actor, brakes)).toHaveLength(story.lineCount);
    }

    const driverLines = await linesOf(driver, brakes);
    expect(driverLines.map((line) => line.kind)).not.toContain("STOCK");
    expect(driverLines.map((line) => line.kind)).not.toContain("MONEY");
    const driverReads = JSON.stringify([driverLines, await stories(driver)]);
    for (const hidden of ["Filtre", String(LABOUR), String(PARTS), "Coût", "xpectedCost", "ctualCost"]) {
      expect(driverReads).not.toContain(hidden);
    }
    const technicianReads = JSON.stringify([await linesOf(technician, brakes), await stories(technician)]);
    expect(technicianReads).not.toContain(String(PARTS));
  });

  it("tells a driver only their own trips, and the counter no documents", async () => {
    expect(find((await stories(driver)).items, `activity:${tripId}`)).toBeUndefined();
    const kinds = (await stories(cashier)).items.map((story) => story.kind);
    expect(kinds).not.toContain("DOCUMENTS");
    expect((await stories(director)).items.map((story) => story.kind)).toContain("DOCUMENTS");
  });

  it("refuses a vehicle of another branch", async () => {
    expect((await api.get(yaounde.token, `/v1/assets/${truck}/stories`)).status).toBe(404);
    expect((await api.get(yaounde.token, `/v1/assets/${truck}/history?story=${brakes}`)).status).toBe(404);
  });

  it("keeps a trip with its stage and its fuel, and a loose expense on its own", async () => {
    const { items } = await stories(director);
    expect(find(items, `activity:${tripId}`)).toMatchObject({
      kind: "TRIPS",
      state: "UNDER_WAY",
      spentMinor: 30_000,
      params: { customerName: "Cimencam", originName: "Douala", destinationName: "Edéa" },
    });
    const loose = items.filter((story) => story.root.entityType === "financial_entry");
    expect(loose).toHaveLength(1);
    expect(loose[0]).toMatchObject({ lineCount: 1, spentMinor: 5_000 });
  });

  it("never splits a story over two pages, and never repeats one", async () => {
    const whole = (await stories(director)).items;
    const walked: VehicleStory[] = [];
    let cursor = "";
    do {
      const response = await api.get(
        director.token,
        `/v1/assets/${truck}/stories?limit=1${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      const page = vehicleStoriesResponse.parse(response.body);
      expect(page.items).toHaveLength(1);
      expect(page.people.length > 0).toBe(cursor === "");
      walked.push(...page.items);
      cursor = page.nextCursor ?? "";
    } while (cursor !== "");
    expect(walked).toEqual(whole);
  });

  it("narrows by kind, person and dates, and still tells the whole story", async () => {
    const whole = find((await stories(director)).items, brakes)!;
    expect((await stories(director, "&kind=STOCK")).items).toEqual([whole]);
    expect((await stories(driver, "&kind=STOCK")).items).toEqual([]);
    expect((await stories(director, `&person=${technician.principalId}`)).items).toEqual([whole]);
    expect((await stories(director, "&to=2020-01-01")).items).toEqual([]);
    expect((await stories(director, "&from=2020-01-01")).items).toEqual((await stories(director)).items);

    const names = (people: ReadonlyArray<{ displayName: string }>) => people.map((person) => person.displayName);
    expect(names((await stories(director)).people)).toEqual(["Awa", "Hervé", "Sali"]);
  });

  it("without the store, the part is read as the cost it was", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", false);
    try {
      const lines = await linesOf(director, brakes);
      expect(lines.map((line) => line.kind)).not.toContain("STOCK");
      expect(find((await stories(director)).items, brakes)!.spentMinor).toBe(LABOUR + PARTS);
    } finally {
      await setModule(ctx.db, workspaceId, "INVENTORY", true);
    }
  });

  it("tells the same story from the problem and from its repair", async () => {
    const fromVehicle = (await linesOf(director, brakes)).map((line) => line.eventId);
    for (const record of [`operational_issue/${issueId}`, `work_order/${workOrderId}`]) {
      const response = await api.get(director.token, `/v1/history/${record}?story=true&limit=100`);
      expect(historyListResponse.parse(response.body).items.map((line) => line.eventId)).toEqual(fromVehicle);
    }
  });

  it("shows the picture on the report, and the receipt only to who reads the entry", async () => {
    const reported = (lines: Awaited<ReturnType<typeof linesOf>>) =>
      lines.find((line) => line.eventType === "operational_issue.reported")!;
    const line = reported(await linesOf(driver, brakes));
    expect(line.files).toEqual([
      { artifactId: picture, mimeType: "image/jpeg", sizeBytes: 2_048, originalFileName: "photo.jpg" },
    ]);

    const withReceipt = (lines: Awaited<ReturnType<typeof linesOf>>) =>
      lines.filter((item) => item.files.some((found) => found.artifactId === receipt)).map((item) => item.kind);
    expect(withReceipt(await linesOf(director, brakes))).toEqual(["MONEY"]);
    expect(withReceipt(await linesOf(driver, brakes))).toEqual([]);
  });

  it("gives a supplier's, a member's and a part's history to the roles that read them", async () => {
    const supplier = `/v1/history/supplier/${supplierId}`;
    expect(historyListResponse.parse((await api.get(director.token, supplier)).body).items[0]).toMatchObject({
      eventType: "supplier.registered",
      kind: null,
    });
    const member = `/v1/history/membership/${driver.principalId}`;
    expect((await api.get(director.token, member)).status).toBe(200);
    expect((await api.get(technician.token, member)).status).toBe(404);
    const part = `/v1/history/stock_movement/${movementId}`;
    expect(historyListResponse.parse((await api.get(technician.token, part)).body).items[0]!.amountMinor).toBeNull();
    expect((await api.get(doualaDriver.token, part)).status).toBe(404);
    expect((await api.get(yaounde.token, part)).status).toBe(404);
  });

  it("keeps the money still to approve out of the posted sums, as the Money tab does", async () => {
    const other = await seedAsset(ctx.app, director.token, { assetCode: "VH002" });
    const repair = async (description: string) => {
      const id = randomUUID();
      await api.ok(director.token, "create-work-order", { workOrderId: id, assetId: other, description, expectedCostMinor: 0 });
      return id;
    };
    const cost = async (by: Actor, workOrderId: string, amountMinor: number, recordStatus: "POSTED" | "SUBMITTED") => {
      const entryId = randomUUID();
      const result = await api.ok(by.token, "record-expense", {
        entryId,
        branchCode: "DLA",
        categoryCode: "REPAIRS",
        economicDate: "2026-08-10",
        amountMinor,
        paymentMethod: "CASH",
        postings: [{ assetId: other, workOrderId, amountMinor }],
      });
      expect(result.recordStatus).toBe(recordStatus);
      return { entryId, expectedVersion: result.rowVersion };
    };
    const [posted, part, waiting, rejected, cancelled] = [
      await repair("Vidange"),
      await repair("Embrayage"),
      await repair("Pneus"),
      await repair("Peinture"),
      await repair("Phares"),
    ];
    await cost(director, posted, 40_000, "POSTED");
    await cost(director, part, 25_000, "POSTED");
    await cost(technician, part, 310_000, "SUBMITTED");
    await cost(technician, waiting, 180_000, "SUBMITTED");
    const refused = await cost(technician, rejected, 150_000, "SUBMITTED");
    await api.ok(finance.token, "reject-entry", { entryId: refused.entryId, reason: "Facture absente" }, refused);
    const doubled = await cost(director, cancelled, 70_000, "POSTED");
    await api.ok(
      finance.token,
      "reverse-entry",
      { reversalEntryId: randomUUID(), originalEntryId: doubled.entryId, reason: "Doublon" },
      doubled,
    );

    const read = async (actor: Actor) => {
      const response = await api.get(actor.token, `/v1/assets/${other}/stories?limit=50`);
      const { items } = vehicleStoriesResponse.parse(response.body);
      return [posted, part, waiting, rejected, cancelled].map((id) => {
        const { spentMinor, spentToApproveMinor, earnedMinor, earnedToApproveMinor } = find(items, `work_order:${id}`)!;
        expect([earnedMinor, earnedToApproveMinor]).toEqual([null, null]);
        return [spentMinor, spentToApproveMinor];
      });
    };
    const sums = await read(director);
    expect(sums).toEqual([
      [40_000, null],
      [25_000, 310_000],
      [null, 180_000],
      [null, null],
      [0, null],
    ]);
    expect(await read(driver)).toEqual(sums.map(() => [null, null]));

    const money = await api.get(director.token, `/v1/assets/${other}/finance?periodCode=2026-08`);
    const tab = assetFinanceResponse.parse(money.body);
    const total = (index: 0 | 1) => sums.reduce((sum, pair) => sum + (pair[index] ?? 0), 0);
    expect(tab.posted.expenseMinor).toBe(total(0));
    expect(tab.pending.expenseMinor).toBe(total(1));
  });

  // Last: it moves the brake story on.
  it("goes on with the same story when the repair is sent back and done again", async () => {
    await api.ok(director.token, "report-repair-not-fixed", {
      workOrderId,
      reason: "La pédale va au plancher",
      safetyCritical: true,
      newIssueId: randomUUID(),
    });
    const back = find((await stories(director)).items, brakes)!;
    expect(back).toMatchObject({ state: "SENT_BACK", offRoad: true });
    expect(back.last.eventType).toMatch(/^(operational_issue\.sent_back|asset_availability\.opened)$/);

    await api.ok(technician.token, "take-issue", { issueId, action: "TAKE" });
    expect(find((await stories(director)).items, brakes)).toMatchObject({
      state: "TAKEN",
      last: { eventType: "operational_issue.taken", actor: { displayName: "Hervé" }, changes: [] },
    });

    const again = randomUUID();
    const order = await api.ok(director.token, "create-work-order", {
      workOrderId: again,
      assetId: truck,
      issueId,
      description: "Reprendre le frein",
      expectedCostMinor: 0,
    });
    const underWay = (await stories(director)).items;
    expect(find(underWay, brakes)).toMatchObject({ state: "BEING_REPAIRED" });
    expect(underWay.filter((story) => story.kind === "MAINTENANCE")).toHaveLength(1);

    await api.ok(
      technician.token,
      "complete-work-order",
      { workOrderId: again, actualCostMinor: 0, summary: "Joint changé" },
      { expectedVersion: order.rowVersion },
    );
    const done = find((await stories(director)).items, brakes)!;
    expect(done.last.eventType).toMatch(/^work_order\.complet/);
    expect(["REPAIRED", "BACK_ON_ROAD"]).toContain(done.state);
  });
});
