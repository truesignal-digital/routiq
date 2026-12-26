import { randomUUID } from "node:crypto";
import {
  assetAttentionResponse,
  assetDetail,
  issueDetail,
  issueListItem,
  vehicleHistoryResponse,
  workOrderDetail,
} from "@routiq/contracts";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../db/client.js";
import {
  approvalRules,
  assetAvailabilityIntervals,
  auditEvents,
  branches,
  financialPostings,
  sourceArtifacts,
  workOrders,
} from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";

/**
 * A finished repair that repaired nothing (#764, #885): the vehicle's driver
 * says so, or whoever may approve it refuses its end. Both put the problem back
 * in the workshop's hands with the reason, the photos and the person's name.
 */
describe("a repair sent back", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let director: Actor;
  let admin: Actor;
  let technician: Actor;
  let finance: Actor;
  let driver: Actor;
  let otherDriver: Actor;
  let elsewhere: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(db);
    workspaceId = seeded.workspace.id;
    const branchIds = [seeded.branch.id];
    const [yaounde] = await db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    director = await seedActor(db, { workspaceId, role: "DIRECTOR" });
    admin = await seedActor(db, { workspaceId, role: "ADMIN", branchIds });
    technician = await seedActor(db, { workspaceId, role: "TECHNICIAN", branchIds });
    finance = await seedActor(db, { workspaceId, role: "FINANCE" });
    driver = await seedActor(db, { workspaceId, role: "DRIVER", branchIds });
    otherDriver = await seedActor(db, { workspaceId, role: "DRIVER", branchIds });
    elsewhere = await seedActor(db, { workspaceId, role: "ADMIN", branchIds: [yaounde!.id] });
    // The end of a repair above 100 000 needs a yes; the spend itself does not.
    await db.insert(approvalRules).values({
      workspaceId,
      commandType: "complete-work-order",
      amountMinMinor: 100_001n,
      requiredRole: "ADMIN" as const,
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function vehicleOf(who: Actor | null): Promise<string> {
    const assetId = await seedAsset(ctx.app, admin.token);
    if (who !== null) {
      await api.ok(
        admin.token,
        "assign-asset",
        { assetId, custodianMembershipId: who.membershipId },
        { expectedVersion: 1 },
      );
    }
    return assetId;
  }

  interface Repair {
    assetId: string;
    issueId: string;
    workOrderId: string;
  }

  /** A vehicle of `driver`, a problem on it unless told otherwise, and its repair declared finished. */
  async function finished(
    options: { safetyCritical?: boolean; costMinor?: number; withoutProblem?: boolean; of?: Actor | null } = {},
  ): Promise<Repair> {
    const assetId = await vehicleOf(options.of === undefined ? driver : options.of);
    const issueId = randomUUID();
    if (!options.withoutProblem) {
      await api.ok(admin.token, "report-issue", {
        issueId,
        assetId,
        description: "Freins qui grincent",
        safetyCritical: options.safetyCritical ?? false,
      });
    }
    const workOrderId = await repair(assetId, options.withoutProblem ? undefined : issueId, options.costMinor);
    return { assetId, issueId, workOrderId };
  }

  async function repair(assetId: string, issueId: string | undefined, costMinor = 0): Promise<string> {
    const workOrderId = randomUUID();
    let planned = await api.ok(technician.token, "create-work-order", {
      workOrderId,
      assetId,
      ...(issueId === undefined ? {} : { issueId }),
      description: "Plaquettes",
      expectedCostMinor: costMinor,
    });
    if (planned.recordStatus === "SUBMITTED") {
      planned = await api.ok(
        director.token,
        "approve-work-order",
        { workOrderId },
        { expectedVersion: planned.rowVersion },
      );
    }
    await api.ok(
      technician.token,
      "complete-work-order",
      { workOrderId, actualCostMinor: costMinor, summary: "Plaquettes changées", resolveLinkedIssue: true },
      { expectedVersion: planned.rowVersion },
    );
    return workOrderId;
  }

  async function photoOf(who: Actor): Promise<string> {
    const id = randomUUID();
    const sha = id.replaceAll("-", "");
    await db.insert(sourceArtifacts).values({
      id,
      workspaceId,
      storageKey: `ws/${workspaceId}/finalized-artifacts/${id}/${sha}`,
      sha256: sha,
      mimeType: "image/jpeg",
      sizeBytes: 2_048n,
      originalFileName: "frein.jpg",
      uploadedByPrincipalId: who.principalId,
    });
    return id;
  }

  const notFixed = (
    who: Actor,
    workOrderId: string,
    options: { safetyCritical?: boolean; newIssueId?: string; photo?: string } = {},
  ) =>
    api.send(
      who.token,
      "report-repair-not-fixed",
      {
        workOrderId,
        reason: "Ça grince toujours",
        newIssueId: options.newIssueId ?? randomUUID(),
        ...(options.safetyCritical === undefined ? {} : { safetyCritical: options.safetyCritical }),
      },
      options.photo === undefined ? {} : { sourceArtifactIds: [options.photo] },
    );

  const problem = async (issueId: string) =>
    issueDetail.parse((await api.get(technician.token, `/v1/issues/${issueId}`)).body);
  const order = async (workOrderId: string) =>
    workOrderDetail.parse((await api.get(technician.token, `/v1/work-orders/${workOrderId}`)).body);
  const vehicle = async (who: Actor, assetId: string) =>
    assetDetail.parse((await api.get(who.token, `/v1/assets/${assetId}`)).body);
  const events = async (entityId: string) =>
    (await db.select().from(auditEvents).where(eq(auditEvents.entityId, entityId))).map((event) => event.eventType);

  it("puts the problem back in To do with the driver's reason, photo and name, and keeps the cost", async () => {
    const { assetId, issueId, workOrderId } = await finished({ costMinor: 60_000 });
    expect((await problem(issueId)).status).toBe("RESOLVED");
    const before = await db.select().from(workOrders).where(eq(workOrders.id, workOrderId));
    const entries = () => db.select().from(financialPostings).where(eq(financialPostings.workOrderId, workOrderId));
    const entriesBefore = await entries();

    const photo = await photoOf(driver);
    const reply = await notFixed(driver, workOrderId, { photo });
    expect(reply).toMatchObject({ status: 200, body: { recordId: workOrderId, recordStatus: "COMPLETED" } });

    const sentBack = {
      reason: "Ça grince toujours",
      by: { displayName: driver.displayName },
      artifacts: [{ artifactId: photo }],
      open: true,
    };
    expect(await problem(issueId)).toMatchObject({
      status: "OPEN",
      resolvedAt: null,
      takenBy: null,
      sentBack: { ...sentBack, workOrderId },
      workOrders: [{ id: workOrderId, status: "COMPLETED", sentBack: true }],
    });
    expect(await order(workOrderId)).toMatchObject({ status: "COMPLETED", sentBack });
    const [after] = await db.select().from(workOrders).where(eq(workOrders.id, workOrderId));
    expect(after).toMatchObject({
      declaredCostMinor: before[0]!.declaredCostMinor,
      costOutcome: before[0]!.costOutcome,
      completedAt: before[0]!.completedAt,
    });
    expect(await entries()).toEqual(entriesBefore);
    expect(await events(issueId)).toContain("operational_issue.sent_back");

    const attention = assetAttentionResponse.parse(
      (await api.get(technician.token, `/v1/assets/${assetId}/attention`)).body,
    );
    expect(attention.items.find((item) => item.subject.id === issueId)).toMatchObject({
      code: "ISSUE_UNPLANNED",
      params: { sentBackReason: "Ça grince toujours", hasCompletedWorkOrder: false },
    });
  });

  it("is only for the person who drives the vehicle: assigned to it, or on the road with it now", async () => {
    const { assetId, issueId, workOrderId } = await finished();
    expect((await vehicle(driver, assetId)).drivenByYou).toBe(true);
    expect((await vehicle(otherDriver, assetId)).drivenByYou).toBeUndefined();
    expect(await notFixed(otherDriver, workOrderId)).toMatchObject({
      status: 403,
      body: { error: { code: "OWN_RECORDS_ONLY" } },
    });

    const activityId = randomUUID();
    const segmentId = randomUUID();
    await api.ok(otherDriver.token, "create-activity", {
      activityId,
      branchCode: "DLA",
      activityTypeCode: "HAULAGE_JOB",
      templateCode: "TRUCKING",
      primarySegmentId: segmentId,
      primaryAssetId: assetId,
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect((await vehicle(otherDriver, assetId)).drivenByYou).toBe(true);
    expect((await notFixed(otherDriver, workOrderId)).status).toBe(200);
    expect((await problem(issueId)).sentBack?.by.displayName).toBe(otherDriver.displayName);
  });

  it("is refused to the workshop, to finance and to another branch", async () => {
    const { issueId, workOrderId } = await finished();
    for (const who of [technician, finance]) {
      expect(await notFixed(who, workOrderId)).toMatchObject({
        status: 403,
        body: { error: { code: "ROLE_FORBIDDEN" } },
      });
    }
    expect((await notFixed(elsewhere, workOrderId)).status).toBe(403);
    expect((await problem(issueId)).status).toBe("RESOLVED");
  });

  it("answers a second report on the same repair with the first one", async () => {
    const { issueId, workOrderId } = await finished();
    expect((await notFixed(driver, workOrderId)).status).toBe(200);
    expect(await notFixed(admin, workOrderId)).toMatchObject({
      status: 409,
      body: { error: { code: "REPAIR_ALREADY_SENT_BACK" } },
    });
    expect((await events(issueId)).filter((type) => type === "operational_issue.sent_back")).toHaveLength(1);
  });

  it("lets a second repair close the problem, and be reported in its turn", async () => {
    const { assetId, issueId, workOrderId } = await finished();
    await notFixed(driver, workOrderId);
    const second = await repair(assetId, issueId);
    expect(await problem(issueId)).toMatchObject({
      status: "RESOLVED",
      sentBack: { open: false },
      workOrders: [
        { id: workOrderId, sentBack: true },
        { id: second, sentBack: false },
      ],
    });
    // The first repair already failed once: it cannot undo what the second one solved.
    expect(await notFixed(driver, workOrderId)).toMatchObject({
      status: 409,
      body: { error: { code: "REPAIR_ALREADY_SENT_BACK" } },
    });
    expect((await problem(issueId)).status).toBe("RESOLVED");
    expect((await notFixed(driver, second)).status).toBe(200);
    expect((await problem(issueId)).sentBack).toMatchObject({ open: true, workOrderId: second });
  });

  it("creates the problem when none was behind the repair", async () => {
    const { workOrderId, assetId } = await finished({ withoutProblem: true });
    const newIssueId = randomUUID();
    const photo = await photoOf(driver);
    expect((await notFixed(driver, workOrderId, { newIssueId, photo })).status).toBe(200);
    expect(await problem(newIssueId)).toMatchObject({
      asset: { id: assetId },
      description: "Ça grince toujours",
      status: "OPEN",
      reportedBy: { displayName: driver.displayName },
      sentBack: { workOrderId, open: true, artifacts: [{ artifactId: photo }] },
    });
    expect((await order(workOrderId)).issue).toMatchObject({ id: newIssueId });
  });

  it("covers a repair still waiting for a yes, and leaves the yes to those who give it", async () => {
    const { assetId, issueId, workOrderId } = await finished({ costMinor: 250_000 });
    expect((await order(workOrderId)).status).toBe("COMPLETION_SUBMITTED");
    expect(await notFixed(admin, workOrderId)).toMatchObject({
      status: 409,
      body: { error: { code: "INVALID_STATE_TRANSITION" } },
    });
    expect(await notFixed(driver, workOrderId)).toMatchObject({
      status: 200,
      body: { recordStatus: "APPROVED" },
    });
    expect(await order(workOrderId)).toMatchObject({ completedAt: null, sentBack: { open: true } });
    expect(await problem(issueId)).toMatchObject({ status: "OPEN", sentBack: { open: true } });
    // The problem and the repair both log it; the story says it once.
    const { items } = vehicleHistoryResponse.parse(
      (await api.get(admin.token, `/v1/assets/${assetId}/history?story=operational_issue:${issueId}`)).body,
    );
    expect(items.filter((line) => /sent_back|completion_rejected/.test(line.eventType))).toMatchObject([
      { eventType: "operational_issue.sent_back", note: "Ça grince toujours", changes: [], actor: { displayName: driver.displayName } },
    ]);
    expect(
      await api.send(driver.token, "approve-work-order-closure", { workOrderId }, { expectedVersion: 3 }),
    ).toMatchObject({ status: 403 });
  });

  describe("and the road", () => {
    const stops = (assetId: string) =>
      db
        .select()
        .from(assetAvailabilityIntervals)
        .where(and(eq(assetAvailabilityIntervals.assetId, assetId), isNull(assetAvailabilityIntervals.closedAt)));

    async function released(): Promise<Repair> {
      const repaired = await finished({ safetyCritical: true });
      await api.ok(admin.token, "release-asset-to-service", {
        assetId: repaired.assetId,
        workOrderId: repaired.workOrderId,
      });
      return repaired;
    }

    it("leaves a vehicle on the road when its driver says it can be driven, or was not asked", async () => {
      for (const safetyCritical of [false, undefined]) {
        const { assetId, issueId, workOrderId } = await released();
        await notFixed(driver, workOrderId, safetyCritical === undefined ? {} : { safetyCritical });
        expect(await stops(assetId)).toEqual([]);
        expect(await problem(issueId)).toMatchObject({ status: "OPEN", assetUnavailable: false });
      }
    });

    it("takes it off the road again when its driver says it cannot", async () => {
      const { assetId, issueId, workOrderId } = await released();
      await notFixed(driver, workOrderId, { safetyCritical: true });
      expect(await stops(assetId)).toMatchObject([{ openedByIssueId: issueId }]);
      expect(await problem(issueId)).toMatchObject({ safetyCritical: true, assetUnavailable: true });
    });

    it("keeps a repaired vehicle off the road on a repair its driver says did nothing", async () => {
      const { assetId, issueId, workOrderId } = await finished({ safetyCritical: true });
      await notFixed(driver, workOrderId);
      expect((await problem(issueId)).safetyCritical).toBe(true);
      const release = (id: string) =>
        api.send(admin.token, "release-asset-to-service", { assetId, workOrderId: id });
      expect((await release(workOrderId)).status).not.toBe(200);
      expect((await vehicle(admin, assetId)).availability).toMatchObject({
        state: "GROUNDED",
        workOrders: [{ id: workOrderId, sentBack: true }],
      });
      const second = await repair(assetId, issueId);
      expect(await release(second)).toMatchObject({ status: 200, body: { recordStatus: "AVAILABLE" } });
    });
  });

  describe("by whoever may approve it", () => {
    const refuse = (
      workOrderId: string,
      options: { version: 1 | 2; photo?: string; newIssueId?: string; safetyCritical?: boolean },
    ) =>
      order(workOrderId).then(({ rowVersion }) => api.send(
        admin.token,
        "reject-work-order-completion",
        {
          workOrderId,
          reason: "Il manque l'essai",
          ...(options.version === 2 ? { newIssueId: options.newIssueId ?? randomUUID() } : {}),
          ...(options.safetyCritical === undefined ? {} : { safetyCritical: options.safetyCritical }),
        },
        { expectedVersion: rowVersion, ...(options.photo ? { sourceArtifactIds: [options.photo] } : {}) },
        options.version,
      ));

    it("shows the same reason and photo on the order and on its problem, and in To do", async () => {
      const { issueId, workOrderId } = await finished({ costMinor: 250_000 });
      const photo = await photoOf(admin);
      expect(await refuse(workOrderId, { version: 2, photo })).toMatchObject({
        status: 200,
        body: { recordStatus: "APPROVED" },
      });
      const sentBack = {
        reason: "Il manque l'essai",
        by: { displayName: admin.displayName },
        artifacts: [{ artifactId: photo }],
        open: true,
      };
      expect(await order(workOrderId)).toMatchObject({ sentBack });
      expect(await problem(issueId)).toMatchObject({ status: "OPEN", takenBy: null, sentBack });

      const again = await api.ok(
        technician.token,
        "complete-work-order",
        { workOrderId, actualCostMinor: 250_000, summary: "Essai fait", resolveLinkedIssue: true },
        { expectedVersion: (await order(workOrderId)).rowVersion },
      );
      await api.ok(admin.token, "approve-work-order-closure", { workOrderId }, { expectedVersion: again.rowVersion });
      expect(await problem(issueId)).toMatchObject({ status: "RESOLVED", sentBack: { open: false } });
    });

    it("creates a problem when none was behind the repair, but not for a v1 client", async () => {
      const newIssueId = randomUUID();
      const first = await finished({ withoutProblem: true, costMinor: 250_000 });
      expect((await refuse(first.workOrderId, { version: 2, newIssueId })).status).toBe(200);
      expect(await problem(newIssueId)).toMatchObject({
        description: "Il manque l'essai",
        sentBack: { workOrderId: first.workOrderId },
      });

      const second = await finished({ withoutProblem: true, costMinor: 250_000 });
      expect((await refuse(second.workOrderId, { version: 1 })).status).toBe(200);
      expect(await order(second.workOrderId)).toMatchObject({ issue: null, sentBack: { reason: "Il manque l'essai" } });
      const issues = (await api.get(admin.token, `/v1/issues?limit=100&assetId=${second.assetId}`)).body as {
        items: unknown[];
      };
      expect(issues.items.map((item) => issueListItem.parse(item))).toEqual([]);
    });
  });
});
