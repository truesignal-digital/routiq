import { nextStepResponse, type NextStep } from "@routiq/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { branches, memberships } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { shortName } from "./next-step.js";

describe("shortName", () => {
  it.each([
    ["Nadège Biloa Etoundi", "Nadège E."],
    ["Samuel tchoumi", "Samuel T."],
    ["Awa", "Awa"],
    ["  Émile   Élé ", "Émile É."],
  ])("%s is %s", (full, short) => {
    expect(shortName(full)).toBe(short);
  });
});

describe("GET /v1/next-step", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let finance: Actor;
  let adminDla: Actor;
  let technician: Actor;
  let driver: Actor;
  let ydeDriver: Actor;
  let dlaTruck: string;
  let ydeTruck: string;

  async function ask(actor: Actor, query: Record<string, string | number>): Promise<NextStep[]> {
    const search = new URLSearchParams(Object.entries(query).map(([key, value]) => [key, String(value)]));
    const response = await api.get(actor.token, `/v1/next-step?${search}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return nextStepResponse.parse(response.body).steps;
  }
  const names = (steps: NextStep[]) => steps.map((step) => [step.kind, ...step.people.map((person) => person.name)]);

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    const dla = seeded.branch.id;
    const [yde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    if (!yde) throw new Error("branch insert returned no row");
    const seed = (displayName: string, role: Parameters<typeof seedActor>[1]["role"], branchIds?: string[]) =>
      seedActor(ctx.db, { workspaceId, role, displayName, ...(branchIds === undefined ? {} : { branchIds }) });
    director = await seed("Emilienne Ngo", "DIRECTOR");
    finance = await seed("Nadège Biloa", "FINANCE");
    adminDla = await seed("Awa Njoya", "ADMIN", [dla]);
    technician = await seed("Samuel Tchoumi", "TECHNICIAN", [dla]);
    driver = await seed("Jean Mbarga", "DRIVER", [dla]);
    ydeDriver = await seed("Paul Essomba", "DRIVER", [yde.id]);
    dlaTruck = await seedAsset(ctx.app, director.token, { branchCode: "DLA" });
    ydeTruck = await seedAsset(ctx.app, director.token, { branchCode: "YDE" });
  });

  afterAll(async () => {
    await ctx.close();
  });

  it("names nobody for an expense that posts on its own, and Finance for one that waits", async () => {
    const expense = { after: "record-expense", branchCode: "DLA" };
    expect(await ask(driver, { ...expense, amountMinor: 100_000 })).toEqual([]);
    expect(await ask(driver, { ...expense, amountMinor: 100_001 })).toEqual([
      { kind: "DECIDE_ENTRY", people: [{ name: "Nadège B.", role: "FINANCE", isYou: false }], others: 0 },
    ]);
  });

  it("goes to the Director above Finance's limit, and for Finance's own expense when Finance is alone", async () => {
    const expense = { after: "record-expense", branchCode: "DLA" };
    expect(names(await ask(driver, { ...expense, amountMinor: 1_000_001 }))).toEqual([["DECIDE_ENTRY", "Emilienne N."]]);
    expect(names(await ask(finance, { ...expense, amountMinor: 500_000 }))).toEqual([["DECIDE_ENTRY", "Emilienne N."]]);
    expect(await ask(director, { ...expense, amountMinor: 5_000_000 })).toEqual([]);
  });

  it("names who plans the repair of a reported truck, and who puts it back when it stops", async () => {
    const report = { after: "report-issue", assetId: dlaTruck };
    expect(names(await ask(driver, report))).toEqual([["PLAN_REPAIR", "Samuel T."]]);
    expect(names(await ask(driver, { ...report, vehicleStops: "true" }))).toEqual([
      ["PLAN_REPAIR", "Samuel T."],
      ["RELEASE", "Awa N."],
    ]);
    const [plan] = await ask(technician, report);
    expect(plan?.people).toEqual([{ name: "Samuel T.", role: "TECHNICIAN", isYou: true }]);
  });

  it("names who approves a work order above the limit, then who repairs, and only the repairer under it", async () => {
    const order = { after: "create-work-order", assetId: dlaTruck };
    expect(names(await ask(technician, { ...order, amountMinor: 100_000 }))).toEqual([["REPAIR", "Samuel T."]]);
    expect(names(await ask(technician, { ...order, amountMinor: 0 }))).toEqual([["REPAIR", "Samuel T."]]);
    expect(names(await ask(technician, { ...order, amountMinor: 100_001 }))).toEqual([
      ["DECIDE_WORK_ORDER", "Awa N."],
      ["REPAIR", "Samuel T."],
    ]);
    // Nobody approves the order they wrote; Direction's own needs nobody.
    expect(names(await ask(adminDla, { ...order, amountMinor: 100_001 }))).toEqual([
      ["DECIDE_WORK_ORDER", "Emilienne N."],
      ["REPAIR", "Samuel T."],
    ]);
    expect(names(await ask(director, { ...order, amountMinor: 5_000_000 }))).toEqual([["REPAIR", "Samuel T."]]);
  });

  it("sends a finished repair to someone other than whoever finished it", async () => {
    const finish = { after: "complete-work-order", assetId: dlaTruck, vehicleStops: "true" };
    expect(names(await ask(technician, finish))).toEqual([["RELEASE", "Awa N."]]);
    expect(names(await ask(adminDla, finish))).toEqual([["RELEASE", "Emilienne N."]]);
  });

  it("names who puts the vehicle back after a finished repair, whoever reads it, never who did the repair", async () => {
    const finished = { after: "approve-work-order-closure", assetId: dlaTruck, vehicleStops: "true" };
    const release = (actor: Actor, makerId: string) => ask(actor, { ...finished, makerId });
    expect(names(await release(driver, technician.principalId))).toEqual([["RELEASE", "Awa N."]]);
    expect((await release(adminDla, technician.principalId))[0]?.people).toEqual([
      { name: "Awa N.", role: "ADMIN", isYou: true },
    ]);
    expect(names(await release(driver, adminDla.principalId))).toEqual([["RELEASE", "Emilienne N."]]);
    expect(await ask(driver, { after: "approve-work-order-closure", assetId: dlaTruck })).toEqual([]);
  });

  it("names who approves the cost of a finished repair when that cost is above the expense limit", async () => {
    const finish = { after: "complete-work-order", assetId: dlaTruck };
    expect(await ask(technician, { ...finish, amountMinor: 100_000, costLineMinor: 100_000 })).toEqual([]);
    expect(
      names(await ask(technician, { ...finish, amountMinor: 450_000, costLineMinor: 450_000, vehicleStops: "true" })),
    ).toEqual([
      ["DECIDE_ENTRY", "Nadège B."],
      ["RELEASE", "Awa N."],
    ]);
    // Several small lines each post on their own, whatever they add up to.
    expect(await ask(technician, { ...finish, amountMinor: 160_000, costLineMinor: 80_000 })).toEqual([]);
  });

  it("falls back to someone who covers the branch when the branch has no one of its own", async () => {
    expect(names(await ask(ydeDriver, { after: "report-issue", assetId: ydeTruck, vehicleStops: "true" }))).toEqual([
      ["PLAN_REPAIR", "Emilienne N."],
      ["RELEASE", "Emilienne N."],
    ]);
  });

  it("names who repairs once a work order is approved", async () => {
    expect(names(await ask(adminDla, { after: "approve-work-order", assetId: dlaTruck }))).toEqual([["REPAIR", "Samuel T."]]);
  });

  it("names who decides a record that already waits, whoever is reading it", async () => {
    const waiting = { after: "record-expense", branchCode: "DLA", amountMinor: 500_000, waiting: "true" };
    const [forDriver] = await ask(finance, { ...waiting, makerId: driver.principalId });
    expect(forDriver?.people).toEqual([{ name: "Nadège B.", role: "FINANCE", isYou: true }]);
    expect(names(await ask(driver, { ...waiting, makerId: finance.principalId }))).toEqual([
      ["DECIDE_ENTRY", "Emilienne N."],
    ]);
  });

  it("keeps a Technicien's count with the Administrateur and sends the Administrateur's own to the Director", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    const count = { after: "count-stock", branchCode: "DLA" };
    expect(names(await ask(technician, count))).toEqual([["DECIDE_STOCK_COUNT", "Awa N."]]);
    expect(names(await ask(adminDla, count))).toEqual([["DECIDE_STOCK_COUNT", "Emilienne N."]]);
    // No Administrateur in Yaoundé: Direction may not decide a Technicien's count, so nobody can.
    expect(await ask(technician, { ...count, branchCode: "YDE" })).toEqual([
      { kind: "DECIDE_STOCK_COUNT", people: [], others: 0 },
    ]);
  });

  it("asks nobody to decide a count that matches the system", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    const count = { after: "count-stock", branchCode: "DLA" };
    expect(await ask(technician, { ...count, countMatches: "true" })).toEqual([]);
    expect(names(await ask(technician, { ...count, countMatches: "false" }))).toEqual([["DECIDE_STOCK_COUNT", "Awa N."]]);
  });

  it("never names the maker of a purchase order or a transfer as its approver", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    for (const [after, kind] of [
      ["submit-purchase-order", "DECIDE_PURCHASE_ORDER"],
      ["submit-transfer-order", "DECIDE_TRANSFER_ORDER"],
    ] as const) {
      const order = { after, branchCode: "DLA", amountMinor: 0 };
      expect(names(await ask(technician, order))).toEqual([[kind, "Awa N."]]);
      expect(names(await ask(adminDla, order))).toEqual([[kind, "Emilienne N."]]);
      expect(names(await ask(director, { ...order, waiting: "true", makerId: adminDla.principalId }))).toEqual([
        [kind, "Emilienne N."],
      ]);
    }
    // Unlike a purchase, a Director's own transfer needs someone else, and Yaoundé has nobody.
    expect(await ask(director, { after: "submit-transfer-order", branchCode: "YDE" })).toEqual([
      { kind: "DECIDE_TRANSFER_ORDER", people: [], others: 0 },
    ]);
  });

  it("names who takes the delivery, who sends a transfer, and someone other than the sender for its arrival", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    expect(names(await ask(adminDla, { after: "approve-purchase-order", branchCode: "DLA" }))).toEqual([
      ["RECEIVE_PURCHASE_ORDER", "Samuel T."],
    ]);
    expect(names(await ask(adminDla, { after: "approve-transfer-order", branchCode: "DLA" }))).toEqual([
      ["SEND_TRANSFER", "Samuel T."],
    ]);
    const arrival = { after: "dispatch-transfer", branchCode: "DLA" };
    expect(names(await ask(adminDla, arrival))).toEqual([["RECEIVE_TRANSFER", "Samuel T."]]);
    expect(names(await ask(technician, arrival))).toEqual([["RECEIVE_TRANSFER", "Awa N."]]);
    expect(names(await ask(adminDla, { ...arrival, waiting: "true", makerId: technician.principalId }))).toEqual([
      ["RECEIVE_TRANSFER", "Awa N."],
    ]);
  });

  it("asks someone of the store's own branch before a technician who covers every branch", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    const travelling = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN", displayName: "Hervé Mballa" });
    const arrival = { after: "dispatch-transfer", branchCode: "YDE" };
    expect(names(await ask(director, arrival))).toEqual([["RECEIVE_TRANSFER", "Hervé M."]]);

    const [yde] = await ctx.db.select({ id: branches.id }).from(branches).where(eq(branches.code, "YDE"));
    if (!yde) throw new Error("no YDE branch");
    const local = await seedActor(ctx.db, { workspaceId, role: "ADMIN", displayName: "Amadou Bello", branchIds: [yde.id] });
    expect(names(await ask(director, arrival))).toEqual([["RECEIVE_TRANSFER", "Amadou B."]]);
    expect(names(await ask(director, { ...arrival, after: "approve-transfer-order" }))).toEqual([
      ["SEND_TRANSFER", "Amadou B."],
    ]);
    // A repair still goes to a technician, wherever they are from.
    expect(names(await ask(director, { after: "report-issue", assetId: ydeTruck }))).toEqual([["PLAN_REPAIR", "Hervé M."]]);

    for (const member of [travelling, local]) {
      await ctx.db
        .update(memberships)
        .set({ deactivatedAt: new Date() })
        .where(eq(memberships.id, member.membershipId));
    }
  });

  it("lets a Director with no colleague approve their own purchase order", async () => {
    await setModule(ctx.db, workspaceId, "INVENTORY", true);
    await setModule(ctx.db, workspaceId, "PURCHASING", true);
    const order = { after: "submit-purchase-order", amountMinor: 20_000 };
    expect(names(await ask(director, { ...order, branchCode: "DLA" }))).toEqual([["DECIDE_PURCHASE_ORDER", "Awa N."]]);
    const [own] = await ask(director, { ...order, branchCode: "YDE" });
    expect(own?.people).toEqual([{ name: "Emilienne N.", role: "DIRECTOR", isYou: true }]);
  });

  it("names three people and counts the rest, and forgets whoever lost access", async () => {
    const extra = [];
    for (const name of ["Alice Fotso", "Brice Kamga", "Chantal Abena"]) {
      extra.push(await seedActor(ctx.db, { workspaceId, role: "FINANCE", displayName: name }));
    }
    const expense = { after: "record-expense", branchCode: "DLA", amountMinor: 500_000 };
    const [four] = await ask(driver, expense);
    expect(four).toMatchObject({ others: 1 });
    expect(four?.people.map((person) => person.name)).toEqual(["Alice F.", "Brice K.", "Chantal A."]);

    for (const member of extra) {
      await ctx.db
        .update(memberships)
        .set({ deactivatedAt: new Date() })
        .where(eq(memberships.id, member.membershipId));
    }
    expect(names(await ask(driver, expense))).toEqual([["DECIDE_ENTRY", "Nadège B."]]);
  });

  it("names nobody while the module that owns the work is off", async () => {
    await setModule(ctx.db, workspaceId, "MAINTENANCE", false);
    expect(await ask(driver, { after: "report-issue", assetId: dlaTruck })).toEqual([]);
    await setModule(ctx.db, workspaceId, "MAINTENANCE", true);
  });

  it("answers 404 for a vehicle outside the caller's branches and 400 for a question it does not know", async () => {
    const outside = await api.get(driver.token, `/v1/next-step?after=report-issue&assetId=${ydeTruck}`);
    expect(outside.status).toBe(404);
    expect((await api.get(driver.token, "/v1/next-step?after=release-asset-to-service")).status).toBe(400);
    expect((await api.get(driver.token, "/v1/next-step")).status).toBe(400);
  });
});
