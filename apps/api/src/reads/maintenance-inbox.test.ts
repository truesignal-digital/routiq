import { randomUUID } from "node:crypto";
import {
  issueListResponse,
  MAINTENANCE_INBOX_SECTIONS,
  maintenanceInbox,
  workOrderListResponse,
  type MaintenanceInboxItem,
  type MaintenanceInboxSectionCode,
} from "@routiq/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import type { Db } from "../db/client.js";
import { approvalRules, branches } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";

/** `GET /v1/maintenance/inbox` (#885): one place for each problem and repair, from reported to back on the road. */
describe("GET /v1/maintenance/inbox", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;
  let workspaceId: string;

  type SeedRole = "DIRECTOR" | "ADMIN" | "DRIVER" | "TECHNICIAN" | "FINANCE";
  interface Member {
    token: string;
    principalId: string;
    name: string;
  }
  let emilienne: Member;
  let boris: Member;
  let herve: Member;
  let paul: Member;
  let driver: Member;
  let elsewhere: Member;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    const seeded = await seedWorkspace(db);
    workspaceId = seeded.workspace.id;
    const [yaounde] = await db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    const member = async (
      role: SeedRole,
      scope: { allBranches: true } | { branchIds: string[] } = { branchIds: [seeded.branch.id] },
    ): Promise<Member> => {
      const { principal } = await seedMember(db, { workspaceId, role, ...scope });
      const session = await createSession(db, { workspaceId, principalId: principal.id });
      return { token: session.token, principalId: principal.id, name: principal.displayName };
    };
    emilienne = await member("DIRECTOR", { allBranches: true });
    boris = await member("ADMIN");
    herve = await member("TECHNICIAN");
    paul = await member("TECHNICIAN");
    driver = await member("DRIVER");
    elsewhere = await member("TECHNICIAN", { branchIds: [yaounde!.id] });
    // A repair above 100 000 needs a yes, and so does its end.
    await db.insert(approvalRules).values(
      ["create-work-order", "complete-work-order"].map((commandType) => ({
        workspaceId,
        commandType,
        amountMinMinor: 100_001n,
        requiredRole: "ADMIN" as const,
      })),
    );
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function run(
    who: Member,
    name: string,
    payload: Record<string, unknown>,
    expectedVersion?: number,
  ): Promise<{ rowVersion: number }> {
    const response = await ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${who.token}` },
      payload: {
        version: 1,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `idem-${randomUUID()}`,
          origin: "HUMAN_UI",
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        },
        payload,
      },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }

  async function get(who: Member, url: string): Promise<unknown> {
    const response = await ctx.app.inject({ url, headers: { authorization: `Bearer ${who.token}` } });
    expect(response.statusCode, response.body).toBe(200);
    return response.json();
  }

  async function sections(who: Member) {
    const inbox = maintenanceInbox.parse(await get(who, "/v1/maintenance/inbox"));
    return Object.fromEntries(
      MAINTENANCE_INBOX_SECTIONS.map((code) => [code, inbox.sections.find((section) => section.code === code)!]),
    ) as unknown as Record<MaintenanceInboxSectionCode, { total: number; items: MaintenanceInboxItem[] }>;
  }

  /** Where a problem is for this reader; more than one place is a bug. */
  async function placeOf(who: Member, issueId: string) {
    const found = Object.entries(await sections(who)).flatMap(([code, { items }]) =>
      items.filter((item) => item.issue?.id === issueId).map((item) => ({ code, item })),
    );
    expect(found).toHaveLength(1);
    return found[0]!;
  }

  async function report(options: { description: string; safetyCritical?: boolean; assetId?: string; branchCode?: string }) {
    const assetId =
      options.assetId ??
      (await seedAsset(ctx.app, emilienne.token, options.branchCode ? { branchCode: options.branchCode } : {}));
    const issueId = randomUUID();
    await run(emilienne, "report-issue", {
      issueId,
      assetId,
      description: options.description,
      safetyCritical: options.safetyCritical ?? false,
    });
    return { assetId, issueId };
  }

  const plan = async (who: Member, assetId: string, issueId: string | undefined, expectedCostMinor = 0) => {
    const workOrderId = randomUUID();
    const { rowVersion } = await run(who, "create-work-order", {
      workOrderId,
      assetId,
      ...(issueId === undefined ? {} : { issueId }),
      description: "Refaire les freins",
      expectedCostMinor,
    });
    return { workOrderId, rowVersion };
  };

  const finish = (who: Member, workOrderId: string, version: number, actualCostMinor = 0) =>
    run(
      who,
      "complete-work-order",
      { workOrderId, actualCostMinor, summary: "Plaquettes changées", resolveLinkedIssue: true },
      version,
    );

  it("moves a problem that stops the vehicle through each section, and says who acts next", async () => {
    const { assetId, issueId } = await report({ description: "Freins morts", safetyCritical: true });

    let place = await placeOf(herve, issueId);
    expect(place).toMatchObject({
      code: "NEW",
      item: {
        next: null,
        workOrder: null,
        issue: { reportedBy: { displayName: emilienne.name }, takenBy: null, offRoad: { until: null } },
      },
    });

    await run(herve, "take-issue", { issueId, action: "TAKE" });
    place = await placeOf(boris, issueId);
    expect(place).toMatchObject({
      code: "TAKEN",
      item: { issue: { takenBy: { principalId: herve.principalId, displayName: herve.name } } },
    });
    expect(place.item.issue?.takenAt).not.toBeNull();

    const { workOrderId, rowVersion } = await plan(herve, assetId, issueId, 250_000);
    place = await placeOf(boris, issueId);
    expect(place).toMatchObject({
      code: "WAITING",
      item: { workOrder: { id: workOrderId, status: "SUBMITTED" }, next: { kind: "DECIDE_WORK_ORDER" } },
    });
    expect(place.item.next?.people).toEqual([expect.objectContaining({ role: "ADMIN", isYou: true })]);

    const approved = await run(boris, "approve-work-order", { workOrderId }, rowVersion);
    place = await placeOf(herve, issueId);
    expect(place).toMatchObject({
      code: "UNDER_WAY",
      item: { next: null, workOrder: { takenBy: { principalId: herve.principalId } } },
    });

    const done = await finish(herve, workOrderId, approved.rowVersion, 250_000);
    place = await placeOf(herve, issueId);
    expect(place).toMatchObject({
      code: "WAITING",
      item: { workOrder: { status: "COMPLETION_SUBMITTED" }, next: { kind: "DECIDE_WORK_ORDER_CLOSURE" } },
    });

    // Sent back: first in the list, with the reason, the person and the time (#746, #764).
    await run(boris, "reject-work-order-completion", { workOrderId, reason: "Il manque l'essai" }, done.rowVersion);
    place = await placeOf(herve, issueId);
    expect(place).toMatchObject({
      code: "SENT_BACK",
      item: {
        issue: { takenBy: null },
        workOrder: { sentBack: { reason: "Il manque l'essai", by: { displayName: boris.name }, open: true } },
      },
    });
    await run(herve, "take-issue", { issueId, action: "TAKE" });
    expect(await placeOf(herve, issueId)).toMatchObject({ code: "UNDER_WAY" });

    const again = await finish(herve, workOrderId, done.rowVersion + 1, 250_000);
    await run(boris, "approve-work-order-closure", { workOrderId }, again.rowVersion);
    place = await placeOf(herve, issueId);
    expect(place).toMatchObject({ code: "TO_RELEASE", item: { releaseBlocked: false, next: { kind: "RELEASE" } } });
    expect(place.item.next?.people).toEqual([expect.objectContaining({ role: "ADMIN", isYou: false })]);

    await run(boris, "release-asset-to-service", { assetId, workOrderId, note: "Essai concluant" });
    place = await placeOf(herve, issueId);
    expect(place).toMatchObject({ code: "DONE", item: { next: null } });
    expect(place.item.issue?.offRoad?.until).not.toBeNull();
  });

  it("never asks the person who did the repair to put a dangerous vehicle back", async () => {
    const { assetId, issueId } = await report({ description: "Direction bloquée", safetyCritical: true });
    const { workOrderId, rowVersion } = await plan(boris, assetId, issueId);
    await finish(boris, workOrderId, rowVersion);
    const { item } = await placeOf(boris, issueId);
    expect(item.next).toMatchObject({ kind: "RELEASE", people: [{ role: "DIRECTOR", isYou: false }] });
  });

  it("holds a repaired vehicle that has another serious problem", async () => {
    const { assetId, issueId } = await report({ description: "Pneu éclaté", safetyCritical: true });
    const { workOrderId, rowVersion } = await plan(herve, assetId, issueId);
    await finish(herve, workOrderId, rowVersion);
    await report({ description: "Frein à main cassé", safetyCritical: true, assetId });
    expect(await placeOf(boris, issueId)).toMatchObject({
      code: "TO_RELEASE",
      item: { releaseBlocked: true, next: null },
    });
  });

  it("puts what can't drive first, then the newest, and the reader's own problems before a colleague's", async () => {
    const older = await report({ description: "Clignotant cassé" });
    const newer = await report({ description: "Siège déchiré" });
    const serious = await report({ description: "Fuite de frein", safetyCritical: true });
    const newest = await report({ description: "Klaxon muet" });
    const ids: string[] = [older, newer, serious, newest].map((entry) => entry.issueId);
    const order = async (who: Member, code: MaintenanceInboxSectionCode) =>
      (await sections(who))[code].items.map((item) => item.issue?.id).filter((id) => id !== undefined && ids.includes(id));

    expect(await order(herve, "NEW")).toEqual([serious.issueId, newest.issueId, newer.issueId, older.issueId]);

    await run(paul, "take-issue", { issueId: serious.issueId, action: "TAKE" });
    await run(herve, "take-issue", { issueId: older.issueId, action: "TAKE" });
    expect(await order(herve, "TAKEN")).toEqual([older.issueId, serious.issueId]);
    expect(await order(paul, "TAKEN")).toEqual([serious.issueId, older.issueId]);
  });

  it("gives a refused repair back to whoever planned it, with the reason", async () => {
    const { assetId, issueId } = await report({ description: "Boîte qui craque" });
    const { workOrderId, rowVersion } = await plan(herve, assetId, issueId, 900_000);
    await run(boris, "reject-work-order", { workOrderId, reason: "Trop cher" }, rowVersion);
    expect(await placeOf(herve, issueId)).toMatchObject({
      code: "TAKEN",
      item: {
        issue: { takenBy: { principalId: herve.principalId } },
        workOrder: { status: "REJECTED", rejectReason: "Trop cher", rejectedBy: { displayName: boris.name } },
      },
    });
  });

  it("brings a repair the driver says was not done back to the top, what can't drive first", async () => {
    const light = await report({ description: "Feu arrière mort" });
    const heavy = await report({ description: "Volant qui tire", safetyCritical: true });
    for (const { assetId, issueId } of [heavy, light]) {
      const { workOrderId, rowVersion } = await plan(herve, assetId, issueId);
      await finish(herve, workOrderId, rowVersion);
      await run(boris, "report-repair-not-fixed", {
        workOrderId,
        reason: "Toujours pareil",
        newIssueId: randomUUID(),
      });
    }
    const top = (await sections(herve)).SENT_BACK;
    expect(top.items.map((item) => item.issue?.id)).toEqual([heavy.issueId, light.issueId]);
    expect(top.items[0]).toMatchObject({ issue: { sentBack: { reason: "Toujours pareil" }, takenBy: null } });
    await run(herve, "take-issue", { issueId: light.issueId, action: "TAKE" });
    expect(await placeOf(herve, light.issueId)).toMatchObject({ code: "TAKEN", item: { issue: { sentBack: { open: true } } } });
  });

  it("shows a repair nobody reported a problem for", async () => {
    const assetId = await seedAsset(ctx.app, emilienne.token);
    const { workOrderId, rowVersion } = await plan(herve, assetId, undefined);
    const ofOrder = async (code: MaintenanceInboxSectionCode) =>
      (await sections(paul))[code].items.find((item) => item.workOrder?.id === workOrderId);
    expect(await ofOrder("UNDER_WAY")).toMatchObject({
      issue: null,
      workOrder: { issue: null, takenBy: { displayName: herve.name } },
    });
    await finish(herve, workOrderId, rowVersion);
    expect(await ofOrder("DONE")).toMatchObject({ issue: null });
  });

  it("tells the workshop who should repair once whoever took it lets it go", async () => {
    const { assetId, issueId } = await report({ description: "Embrayage qui patine" });
    await run(herve, "take-issue", { issueId, action: "TAKE" });
    const { workOrderId, rowVersion } = await plan(herve, assetId, issueId, 250_000);
    await run(boris, "approve-work-order", { workOrderId }, rowVersion);
    expect(await placeOf(herve, issueId)).toMatchObject({ code: "UNDER_WAY", item: { next: null } });

    await run(herve, "take-issue", { issueId, action: "LET_GO" });
    const place = await placeOf(herve, issueId);
    expect(place).toMatchObject({
      code: "UNDER_WAY",
      item: { issue: { takenBy: null }, workOrder: { issue: { taken: false } }, next: { kind: "REPAIR" } },
    });
    expect(place.item.next?.people).toContainEqual(expect.objectContaining({ role: "TECHNICIAN" }));
  });

  it("gives a person only the problems they reported themselves", async () => {
    const { issueId } = await report({ description: "Klaxon muet" });
    const listed = async (who: Member, query = "") =>
      issueListResponse.parse(await get(who, `/v1/issues${query}`)).items.map((item) => item.id);

    expect(await listed(emilienne, "?reportedBy=ME")).toContain(issueId);
    expect(await listed(herve, "?reportedBy=ME")).not.toContain(issueId);
    expect(await listed(herve)).toContain(issueId);
  });

  it("shows a driver the same rows, and nobody the rows of a branch they don't cover", async () => {
    const here = await report({ description: "Vitre fendue" });
    const there = await report({ description: "Batterie faible", branchCode: "YDE" });
    const seen = async (who: Member) => (await sections(who)).NEW.items.map((item) => item.issue?.id);

    expect(await seen(driver)).toContain(here.issueId);
    expect(await seen(driver)).not.toContain(there.issueId);
    expect(await seen(elsewhere)).toEqual([there.issueId]);
    expect((await sections(elsewhere)).NEW.total).toBe(1);

    const response = await ctx.app.inject({ url: "/v1/maintenance/inbox" });
    expect(response.statusCode).toBe(401);
  });

  it("filters the lists by who is on a problem and by what is typed", async () => {
    const mine = await report({ description: "Essuie-glace en panne" });
    const free = await report({ description: "Essuie-glace tordu" });
    await run(herve, "take-issue", { issueId: mine.issueId, action: "TAKE" });
    const issues = async (query: string) =>
      issueListResponse.parse(await get(herve, `/v1/issues?limit=100&${query}`)).items;

    expect((await issues("search=essuie&taker=ME")).map((issue) => issue.id)).toEqual([mine.issueId]);
    expect((await issues("search=essuie&taker=NOBODY")).map((issue) => issue.id)).toEqual([free.issueId]);
    const [found] = await issues("search=essuie&taker=ME");
    expect((await issues(`search=PB-${String(found!.number).padStart(4, "0")}`)).map((issue) => issue.id)).toContain(
      mine.issueId,
    );
    // A percent sign is a character to look for, not "anything".
    expect(await issues("search=%25")).toEqual([]);

    const { workOrderId } = await plan(herve, mine.assetId, mine.issueId);
    const orders = workOrderListResponse.parse(await get(herve, "/v1/work-orders?limit=100&search=refaire")).items;
    expect(orders.map((order) => order.id)).toContain(workOrderId);
    expect(orders.find((order) => order.id === workOrderId)?.takenBy.displayName).toBe(herve.name);
  });
});
