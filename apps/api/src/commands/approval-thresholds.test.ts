import { randomUUID } from "node:crypto";
import type { ApprovalThresholdsResponse, Role } from "@routiq/contracts";
import { and, eq, isNotNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import type { Db } from "../db/client.js";
import { approvalRuleChanges, approvalRules, auditEvents, branches } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";
import { currentPeriodCode } from "./periods.js";

/**
 * #354: Direction moves both bands of the money chain from Company settings,
 * through update-approval-threshold v2, and reads them back with the chain
 * each role now meets. #711: an Administrator may too, and moves the company's
 * rule whatever their branches.
 */
describe("approval thresholds (#354)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;
  let workspaceId: string;
  let branchId: string;
  let assetId: string;
  const tokens = {} as Record<Role, string>;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    const seeded = await seedWorkspace(db);
    workspaceId = seeded.workspace.id;
    branchId = seeded.branch.id;
    for (const role of ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const member = await seedMember(db, { workspaceId, role, allBranches: true });
      tokens[role] = (await createSession(db, { workspaceId, principalId: member.principal.id })).token;
    }
    assetId = await seedAsset(ctx.app, tokens.DIRECTOR);
  });

  afterAll(async () => {
    await ctx.close();
  });

  function read(token: string) {
    return ctx.app.inject({
      method: "GET",
      url: "/v1/approval-thresholds",
      headers: { authorization: `Bearer ${token}` },
    });
  }

  async function current(): Promise<ApprovalThresholdsResponse> {
    const response = await read(tokens.DIRECTOR);
    expect(response.statusCode).toBe(200);
    return response.json() as ApprovalThresholdsResponse;
  }

  function post(
    token: string,
    name: string,
    version: number,
    payload: Record<string, unknown>,
    envelope: Record<string, unknown> = {},
  ) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        version,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `idem-${randomUUID()}`,
          origin: "HUMAN_UI",
          ...envelope,
        },
        payload,
      },
    });
  }

  async function setBands(recordingThresholdMinor: number, financeCeilingMinor: number) {
    const { version } = await current();
    return post(
      tokens.DIRECTOR,
      "update-approval-threshold",
      2,
      { recordingThresholdMinor, financeCeilingMinor },
      { expectedVersion: version },
    );
  }

  async function recordExpense(token: string, amountMinor: number): Promise<string> {
    const response = await post(token, "record-expense", 1, {
      entryId: randomUUID(),
      branchCode: "DLA",
      categoryCode: "FUEL",
      economicDate: `${currentPeriodCode(new Date(), "Africa/Douala")}-15`,
      amountMinor,
      paymentMethod: "MOMO",
      paymentReference: `MOMO-${randomUUID()}`,
      postings: [{ assetId, amountMinor }],
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as { recordStatus: string }).recordStatus;
  }

  async function changeRows() {
    return db
      .select()
      .from(approvalRuleChanges)
      .where(eq(approvalRuleChanges.workspaceId, workspaceId));
  }

  describe("GET /v1/approval-thresholds", () => {
    it("shows Direction the default bands and, per role, the chain its own entries meet", async () => {
      const body = await current();
      expect(body).toMatchObject({
        currency: "XAF",
        recordingThresholdMinor: 100_000,
        financeCeilingMinor: 1_000_000,
        workOrderThresholdMinor: 100_000,
        overrides: [],
        lastChange: null,
      });
      expect(body.affectedRoles.sort()).toEqual(
        ["ADMIN", "CASHIER", "DRIVER", "FINANCE", "TECHNICIAN"].sort(),
      );
      const chainOf = (role: Role) =>
        body.roles.find((entry) => entry.role === role)?.chains.find(
          (chain) => chain.commandType === "record-expense",
        )?.steps;
      expect(chainOf("DRIVER")).toEqual([
        { upToMinor: 100_000, outcome: "POSTS_DIRECTLY" },
        { upToMinor: 1_000_000, outcome: "FINANCE_APPROVES" },
        { upToMinor: null, outcome: "DIRECTION_APPROVES" },
      ]);
      expect(chainOf("FINANCE")).toEqual([
        { upToMinor: 100_000, outcome: "POSTS_DIRECTLY" },
        { upToMinor: 1_000_000, outcome: "FINANCE_PEER_APPROVES" },
        { upToMinor: null, outcome: "DIRECTION_APPROVES" },
      ]);
      expect(chainOf("DIRECTOR")).toEqual([{ upToMinor: null, outcome: "POSTS_DIRECTLY" }]);
    });

    it("is for the Director and the Administrators: every other role is refused (#711)", async () => {
      expect((await read(tokens.ADMIN)).statusCode).toBe(200);
      for (const role of ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
        const response = await read(tokens[role]);
        expect(response.statusCode, role).toBe(403);
      }
    });
  });

  describe("update-approval-threshold v2", () => {
    it("refuses every role but the Director and the Administrators (#711)", async () => {
      const { version } = await current();
      for (const role of ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
        const response = await post(
          tokens[role],
          "update-approval-threshold",
          2,
          { recordingThresholdMinor: 150_000, financeCeilingMinor: 1_000_000 },
          { expectedVersion: version },
        );
        expect(response.statusCode, role).toBe(403);
        expect(response.json()).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
      }
    });

    it("keeps the recording threshold below the Finance ceiling, with a stable code", async () => {
      for (const [recording, ceiling] of [
        [1_000_000, 1_000_000],
        [2_000_000, 1_000_000],
      ] as const) {
        const response = await setBands(recording, ceiling);
        expect(response.statusCode).toBe(422);
        expect(response.json()).toMatchObject({
          error: { code: "RECORDING_THRESHOLD_NOT_BELOW_CEILING" },
        });
      }
      expect(await current()).toMatchObject({
        recordingThresholdMinor: 100_000,
        financeCeilingMinor: 1_000_000,
      });
    });

    it("refuses a change made against bands that moved since they were read", async () => {
      const { version } = await current();
      const missing = await post(tokens.DIRECTOR, "update-approval-threshold", 2, {
        recordingThresholdMinor: 150_000,
        financeCeilingMinor: 1_000_000,
      });
      expect(missing.statusCode).toBe(400);
      expect(missing.json()).toMatchObject({ error: { code: "EXPECTED_VERSION_REQUIRED" } });
      const stale = await post(
        tokens.DIRECTOR,
        "update-approval-threshold",
        2,
        { recordingThresholdMinor: 150_000, financeCeilingMinor: 1_000_000 },
        { expectedVersion: version - 1 },
      );
      expect(stale.statusCode).toBe(409);
      expect(stale.json()).toMatchObject({ error: { code: "VERSION_CONFLICT" } });
    });

    it("moves both bands at once: recording, and who decides", async () => {
      expect(await recordExpense(tokens.DRIVER, 150_000)).toBe("SUBMITTED");
      const before = await changeRows();

      const response = await setBands(200_000, 2_000_000);
      expect(response.statusCode).toBe(200);

      expect(await recordExpense(tokens.DRIVER, 150_000)).toBe("POSTED");
      expect(await recordExpense(tokens.ADMIN, 200_000)).toBe("POSTED");
      expect(await recordExpense(tokens.ADMIN, 200_001)).toBe("SUBMITTED");

      const body = await current();
      expect(body).toMatchObject({ recordingThresholdMinor: 200_000, financeCeilingMinor: 2_000_000 });
      expect(
        body.roles.find((entry) => entry.role === "CASHIER")?.chains[0]?.steps,
      ).toEqual([
        { upToMinor: 200_000, outcome: "POSTS_DIRECTLY" },
        { upToMinor: 2_000_000, outcome: "FINANCE_APPROVES" },
        { upToMinor: null, outcome: "DIRECTION_APPROVES" },
      ]);

      // One change, one notice for the members it moves, one audit event.
      const after = await changeRows();
      expect(after.length).toBe(before.length + 1);
      expect(body.lastChange).not.toBeNull();
      const commandId = (response.json() as { commandId: string }).commandId;
      const events = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        eventType: "approval-threshold.updated",
        beforeState: { recordingThresholdMinor: "100000", financeCeilingMinor: "1000000" },
        afterState: { recordingThresholdMinor: "200000", financeCeilingMinor: "2000000" },
      });

      const notice = await ctx.app.inject({
        method: "GET",
        url: "/v1/approval-chain",
        headers: { authorization: `Bearer ${tokens.FINANCE}` },
      });
      expect(notice.json()).toMatchObject({ notice: { changeId: after.at(-1)?.id } });
    });

    it("lets Finance decide up to the new ceiling, and only Direction above it", async () => {
      // A cashier's 1 500 000 entry: inside Finance's new band of 2 000 000.
      const entryId = randomUUID();
      const recorded = await post(tokens.CASHIER, "record-expense", 1, {
        entryId,
        branchCode: "DLA",
        categoryCode: "FUEL",
        economicDate: `${currentPeriodCode(new Date(), "Africa/Douala")}-15`,
        amountMinor: 1_500_000,
        paymentMethod: "MOMO",
        paymentReference: `MOMO-${randomUUID()}`,
        postings: [{ assetId, amountMinor: 1_500_000 }],
      });
      expect(recorded.json()).toMatchObject({ recordStatus: "SUBMITTED" });
      const approved = await post(tokens.FINANCE, "approve-entry", 1, { entryId }, { expectedVersion: 1 });
      expect(approved.statusCode).toBe(200);
    });

    it("writes nothing when neither band moves", async () => {
      const before = await changeRows();
      const { version } = await current();
      const response = await setBands(200_000, 2_000_000);
      expect(response.statusCode).toBe(200);
      expect(await changeRows()).toHaveLength(before.length);
      expect((await current()).version).toBe(version);

      // #153 (develop): every committed command leaves an audit event, so the
      // no-op files command.no_change against itself, not a threshold change.
      const commandId = (response.json() as { commandId: string }).commandId;
      const events = await db
        .select({ eventType: auditEvents.eventType, entityType: auditEvents.entityType })
        .from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)));
      expect(events).toEqual([{ eventType: "command.no_change", entityType: "command" }]);
    });

    it("leaves a branch's or a category's own rule alone, and lists it apart", async () => {
      await db.insert(approvalRules).values({
        workspaceId,
        commandType: "record-expense",
        categoryCode: "FUEL",
        branchId,
        amountMinMinor: null,
        amountMaxMinor: 50_000n,
        requiredRole: "DRIVER",
        createdByCommandId: null,
      });

      expect((await setBands(300_000, 3_000_000)).statusCode).toBe(200);

      const [override] = await db
        .select({ amountMaxMinor: approvalRules.amountMaxMinor })
        .from(approvalRules)
        .where(
          and(
            eq(approvalRules.workspaceId, workspaceId),
            eq(approvalRules.branchId, branchId),
            eq(approvalRules.categoryCode, "FUEL"),
          ),
        );
      expect(override?.amountMaxMinor).toBe(50_000n);
      expect((await current()).overrides).toEqual([
        {
          commandType: "record-expense",
          branchName: "Douala",
          categoryCode: "FUEL",
          amountMinMinor: null,
          amountMaxMinor: 50_000,
          requiredRole: "DRIVER",
        },
      ]);
    });
  });

  describe("update-approval-threshold v3: the work-order limit", () => {
    async function send(payload: Record<string, unknown>) {
      const { version } = await current();
      return post(tokens.DIRECTOR, "update-approval-threshold", 3, payload, { expectedVersion: version });
    }
    const money = { recordingThresholdMinor: 300_000, financeCeilingMinor: 3_000_000 };

    async function orderStatus(token: string, expectedCostMinor: number): Promise<string> {
      const response = await post(token, "create-work-order", 1, {
        workOrderId: randomUUID(),
        assetId,
        description: "Freins",
        expectedCostMinor,
      });
      expect(response.statusCode).toBe(200);
      return (response.json() as { recordStatus: string }).recordStatus;
    }

    it("stayed where it was while v2 moved the money bands", async () => {
      expect(await current()).toMatchObject({ ...money, workOrderThresholdMinor: 100_000 });
    });

    it("moves it alone: orders follow, nobody's entries do, and the screen says who changed it", async () => {
      const before = await changeRows();
      const response = await send({ ...money, workOrderThresholdMinor: 250_000 });
      expect(response.statusCode).toBe(200);
      expect(await current()).toMatchObject({ ...money, workOrderThresholdMinor: 250_000 });
      expect(await orderStatus(tokens.TECHNICIAN, 250_000)).toBe("APPROVED");
      expect(await orderStatus(tokens.TECHNICIAN, 250_001)).toBe("SUBMITTED");
      expect(await orderStatus(tokens.ADMIN, 250_001)).toBe("SUBMITTED");
      expect(await orderStatus(tokens.DIRECTOR, 250_001)).toBe("APPROVED");

      expect(await changeRows()).toHaveLength(before.length);
      const { lastChange } = await current();
      expect(lastChange?.changedBy).not.toBeNull();
      expect(new Date(lastChange!.changedAt).getTime()).toBeGreaterThan(
        Math.max(...before.map((row) => row.changedAt.getTime())),
      );

      const commandId = (response.json() as { commandId: string }).commandId;
      const [event] = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)));
      expect(event).toMatchObject({
        eventType: "approval-threshold.updated",
        beforeState: { workOrderThresholdMinor: "100000" },
        afterState: { workOrderThresholdMinor: "250000" },
        changedFields: ["workOrderThresholdMinor"],
      });
    });

    it("leaves it alone when the form does not send it", async () => {
      expect((await send({ recordingThresholdMinor: 310_000, financeCeilingMinor: 3_000_000 })).statusCode).toBe(200);
      expect(await current()).toMatchObject({ recordingThresholdMinor: 310_000, workOrderThresholdMinor: 250_000 });
    });

    it("may sit above the Finance ceiling: orders are not decided by Finance", async () => {
      expect((await send({ ...money, workOrderThresholdMinor: 5_000_000 })).statusCode).toBe(200);
      expect((await send({ ...money, workOrderThresholdMinor: 0 })).statusCode).toBe(200);
      expect(await orderStatus(tokens.TECHNICIAN, 0)).toBe("APPROVED");
      expect(await orderStatus(tokens.TECHNICIAN, 1)).toBe("SUBMITTED");
    });

    it("is not shown while Maintenance is off, and keeps its amount", async () => {
      await setModule(db, workspaceId, "MAINTENANCE", false);
      expect(await current()).toMatchObject({ workOrderThresholdMinor: null });
      await setModule(db, workspaceId, "MAINTENANCE", true);
      expect(await current()).toMatchObject({ workOrderThresholdMinor: 0 });
    });

    it("is still read and changed while Finance is off, with nothing about money entries", async () => {
      await setModule(db, workspaceId, "FINANCE", false);
      try {
        const before = await current();
        expect(before).toMatchObject({ ...money, workOrderThresholdMinor: 0, roles: [], affectedRoles: [] });
        expect((await read(tokens.TECHNICIAN)).statusCode).toBe(403);

        expect((await send({ ...money, workOrderThresholdMinor: 400_000 })).statusCode).toBe(200);
        const after = await current();
        expect(after).toMatchObject({ ...money, workOrderThresholdMinor: 400_000 });
        expect(after.lastChange?.changedAt).not.toBe(before.lastChange?.changedAt);
        expect(await orderStatus(tokens.TECHNICIAN, 400_000)).toBe("APPROVED");
        expect(await orderStatus(tokens.TECHNICIAN, 400_001)).toBe("SUBMITTED");
      } finally {
        await setModule(db, workspaceId, "FINANCE", true);
      }
      expect((await current()).roles).not.toEqual([]);
    });
  });

  describe("an Administrator scoped to one branch (#711)", () => {
    const ADMIN_NAME = "Aminatou Administrator";
    let scopedToken: string;
    let scopedPrincipalId: string;

    beforeAll(async () => {
      const [yaounde] = await db
        .insert(branches)
        .values({ workspaceId, code: "YDE", name: "Yaoundé" })
        .returning();
      const member = await seedMember(db, {
        workspaceId,
        role: "ADMIN",
        branchIds: [yaounde!.id],
        username: ADMIN_NAME,
      });
      scopedPrincipalId = member.principal.id;
      scopedToken = (await createSession(db, { workspaceId, principalId: scopedPrincipalId })).token;
    });

    const branchRules = () =>
      db
        .select({ id: approvalRules.id })
        .from(approvalRules)
        .where(and(eq(approvalRules.workspaceId, workspaceId), isNotNull(approvalRules.branchId)));

    async function chainNotice(token: string) {
      const response = await ctx.app.inject({
        method: "GET",
        url: "/v1/approval-chain",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      return (response.json() as { notice: { changedBy: string | null } | null }).notice;
    }

    it("changes the company's bands, not a branch copy, and the audit event and notice name them", async () => {
      expect((await read(scopedToken)).statusCode).toBe(200);
      const branchRulesBefore = await branchRules();
      const { version } = await current();

      const response = await post(
        scopedToken,
        "update-approval-threshold",
        2,
        { recordingThresholdMinor: 250_000, financeCeilingMinor: 2_500_000 },
        { expectedVersion: version },
      );
      expect(response.statusCode).toBe(200);

      // The workspace-wide bands moved; no rule kept to a branch was written.
      expect(await current()).toMatchObject({ recordingThresholdMinor: 250_000, financeCeilingMinor: 2_500_000 });
      expect(await branchRules()).toEqual(branchRulesBefore);
      expect(await recordExpense(tokens.DRIVER, 250_000)).toBe("POSTED");

      const commandId = (response.json() as { commandId: string }).commandId;
      const [event] = await db
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)));
      expect(event).toMatchObject({
        eventType: "approval-threshold.updated",
        actorPrincipalId: scopedPrincipalId,
        afterState: { recordingThresholdMinor: "250000", financeCeilingMinor: "2500000" },
      });

      expect((await current()).lastChange).toMatchObject({ changedBy: ADMIN_NAME });
      expect(await chainNotice(tokens.FINANCE)).toMatchObject({ changedBy: ADMIN_NAME });
      expect(await chainNotice(tokens.ADMIN)).toMatchObject({ changedBy: ADMIN_NAME });
      // Nobody is told about their own change.
      expect(await chainNotice(scopedToken)).toBeNull();
    });

    it("moves the company's band through v1 too", async () => {
      const branchRulesBefore = await branchRules();
      const response = await post(scopedToken, "update-approval-threshold", 1, {
        commandType: "approve-entry",
        amountMaxMinor: 2_600_000,
      });
      expect(response.statusCode).toBe(200);
      expect(await current()).toMatchObject({ financeCeilingMinor: 2_600_000 });
      expect(await branchRules()).toEqual(branchRulesBefore);
    });
  });
});
