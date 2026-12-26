import { randomUUID } from "node:crypto";
import {
  historyListResponse,
  vehicleHistoryResponse,
  vehicleStoriesResponse,
  type VehicleStory,
} from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { financialEntries } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { currentBusinessDate } from "./business-date.js";

const COST = 35_000;
const ASKED = 450_000;

/**
 * A July trip and its July fuel, a problem seen in July and paid for by the
 * technician: everything is recorded today, and read under the day it happened.
 */
describe("a history by the day things happened", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let director: Actor;
  let finance: Actor;
  let technician: Actor;
  let driver: Actor;
  let truck: string;
  const issueId = randomUUID();
  const workOrderId = randomUUID();
  const tripId = randomUUID();
  const fuelId = randomUUID();
  const costId = randomUUID();
  const refusedId = randomUUID();
  const brakes = `operational_issue:${issueId}`;
  const today = currentBusinessDate(new Date(), "Africa/Douala");

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    const workspaceId = seeded.workspace.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR", displayName: "Awa" });
    finance = await seedActor(ctx.db, { workspaceId, role: "FINANCE", displayName: "Nadège" });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Hervé" });
    driver = await seedActor(ctx.db, { workspaceId, role: "DRIVER", displayName: "Sali" });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH003" });

    await api.ok(driver.token, "report-issue", { issueId, assetId: truck, description: "Garde-boue", safetyCritical: false });
    const order = await api.ok(technician.token, "create-work-order", {
      workOrderId,
      assetId: truck,
      issueId,
      description: "Refaire le garde-boue",
      expectedCostMinor: COST,
    });
    await api.ok(
      technician.token,
      "complete-work-order",
      {
        workOrderId,
        summary: "Garde-boue refait",
        costOutcome: "LINES",
        costLines: [{ entryId: costId, categoryCode: "REPAIRS", amountMinor: COST, economicDate: today }],
        settlement: { paidBy: "PERSON" },
      },
      { expectedVersion: order.rowVersion },
      3,
    );
    const [entry] = await ctx.db.select().from(financialEntries).where(eq(financialEntries.id, costId));
    for (const amountMinor of [20_000, 15_000]) {
      await api.ok(finance.token, "record-payment", {
        paymentId: randomUUID(),
        settlementId: entry!.settlementId!,
        direction: "OUT",
        amountMinor,
        method: "CASH",
        paidOn: today,
      });
    }

    await api.ok(director.token, "create-activity", {
      activityId: tripId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: randomUUID(),
      primaryAssetId: truck,
      startedAt: "2026-07-21T06:00:00Z",
      customerName: "Bafoussam Market",
    });
    const expense = (entryId: string, categoryCode: string, amountMinor: number, economicDate: string) => ({
      entryId,
      branchCode: "DLA",
      categoryCode,
      economicDate,
      amountMinor,
      paymentMethod: "CASH",
      postings: [{ assetId: truck, amountMinor }],
    });
    await api.ok(director.token, "record-expense", expense(fuelId, "FUEL", 1_180_000, "2026-07-12"));
    const asked = await api.ok(driver.token, "record-expense", expense(refusedId, "REPAIRS", ASKED, "2026-07-15"));
    expect(asked.recordStatus).toBe("SUBMITTED");
    await api.ok(
      finance.token,
      "reject-entry",
      { entryId: refusedId, reason: "Facture absente" },
      { expectedVersion: asked.rowVersion },
    );
  }, 60_000);

  afterAll(async () => {
    await ctx?.close();
  });

  async function stories(actor: Actor, query = ""): Promise<VehicleStory[]> {
    const response = await api.get(actor.token, `/v1/assets/${truck}/stories?limit=50${query}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return vehicleStoriesResponse.parse(response.body).items;
  }
  async function lines(actor: Actor, query = "") {
    const response = await api.get(actor.token, `/v1/assets/${truck}/history?limit=100${query}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return vehicleHistoryResponse.parse(response.body).items;
  }
  async function record(actor: Actor, path: string) {
    const response = await api.get(actor.token, `/v1/history/${path}?limit=100`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return historyListResponse.parse(response.body).items;
  }
  const find = (items: readonly VehicleStory[], id: string) => items.find((story) => story.id === id)!;

  it("files a July trip and July fuel in July, and says when they were recorded", async () => {
    const items = await stories(director);
    expect(find(items, `financial_entry:${fuelId}`)).toMatchObject({
      happenedOn: "2026-07-12",
      last: { happenedAt: null, recordedOn: today },
    });
    expect(find(items, `activity:${tripId}`)).toMatchObject({
      happenedOn: "2026-07-21",
      last: { happenedAt: "2026-07-21T06:00:00.000Z", recordedOn: today },
    });
    expect(find(items, brakes)).toMatchObject({ happenedOn: today, last: { recordedOn: null } });
    expect(items.map((story) => story.happenedOn)).toEqual(items.map((story) => story.happenedOn).sort().reverse());
  });

  it("answers what happened in July, on the stories and on the lines", async () => {
    const july = "&from=2026-07-01&to=2026-07-31";
    expect((await stories(director, july)).map((story) => story.id)).toEqual([
      `activity:${tripId}`,
      `financial_entry:${refusedId}`,
      `financial_entry:${fuelId}`,
    ]);
    const found = await lines(director, july);
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((line) => line.happenedOn.startsWith("2026-07"))).toBe(true);
    expect((await stories(director, `&from=${today}`)).map((story) => story.id)).not.toContain(`financial_entry:${fuelId}`);
  });

  it("walks the days one line at a time without losing or repeating one", async () => {
    const whole = (await lines(director)).map((line) => line.eventId);
    const walked: string[] = [];
    let cursor = "";
    do {
      const response = await api.get(
        director.token,
        `/v1/assets/${truck}/history?limit=1${cursor === "" ? "" : `&cursor=${encodeURIComponent(cursor)}`}`,
      );
      const page = vehicleHistoryResponse.parse(response.body);
      walked.push(...page.items.map((line) => line.eventId));
      cursor = page.nextCursor ?? "";
    } while (cursor !== "" && walked.length <= whole.length);
    expect(walked).toEqual(whole);
  });

  it("names who reported it and who repaired it, not the last person who touched it", async () => {
    expect(find(await stories(director), brakes)).toMatchObject({
      opening: { actor: { displayName: "Sali" } },
      handledBy: { displayName: "Hervé" },
      last: { eventType: "work_order.completed" },
      spentMinor: COST,
      payers: [{ paidBy: "PERSON", name: "Hervé", settled: true }],
    });
    expect(find(await stories(director), `financial_entry:${refusedId}`)).toMatchObject({
      state: "REFUSED",
      opening: { actor: { displayName: "Sali" }, amountMinor: ASKED },
      handledBy: { displayName: "Nadège" },
    });
  });

  it("tells each payment, and what was left after it, on the repair and on the expense", async () => {
    const told = [
      expect.objectContaining({ amountMinor: 15_000, params: expect.objectContaining({ leftMinor: 0, partyName: "Hervé" }) }),
      expect.objectContaining({ amountMinor: 20_000, params: expect.objectContaining({ leftMinor: 15_000, partyName: "Hervé" }) }),
    ];
    const paid = (items: ReadonlyArray<{ eventType: string }>) => items.filter((line) => line.eventType === "payment.recorded");
    expect(paid(await lines(director, `&story=${brakes}`))).toEqual(told);
    expect(paid(await record(director, `financial_entry/${costId}`))).toEqual(told);
  });

  it("keeps the payments and the payer from a role that may not read the expense", async () => {
    expect((await lines(driver, `&story=${brakes}`)).map((line) => line.kind)).not.toContain("MONEY");
    expect(find(await stories(driver), brakes)).toMatchObject({ payers: [], spentMinor: null });
    expect((await lines(technician)).map((line) => line.subject.id)).not.toContain(fuelId);
  });

  it("never says how the cost was typed", async () => {
    expect(JSON.stringify(await lines(director, `&story=${brakes}`))).not.toMatch(/costOutcome|LINES/);
  });
});
