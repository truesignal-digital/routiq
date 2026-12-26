import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import type { Db } from "../db/client.js";
import { auditEvents, branches, operationalIssues } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedMember, seedWorkspace } from "../test/seed.js";

/**
 * take-issue.v1 (#885): "I'm on it". It tells colleagues who looks at a
 * problem and reserves nothing, so anyone who repairs may take over, and every
 * change of person is on record.
 */
describe("take-issue.v1", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let db: Db;

  type SeedRole = "DIRECTOR" | "ADMIN" | "DRIVER" | "TECHNICIAN" | "FINANCE";
  interface Member {
    token: string;
    principalId: string;
    name: string;
  }
  let director: Member;
  let admin: Member;
  let driver: Member;
  let finance: Member;
  let herve: Member;
  let paul: Member;
  let elsewhere: Member;

  beforeAll(async () => {
    ctx = await createTestApp();
    db = ctx.db;
    const seeded = await seedWorkspace(db);
    const workspaceId = seeded.workspace.id;
    const [yaounde] = await db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    const member = async (
      role: SeedRole,
      scope: { allBranches: true } | { branchIds: string[] } = { branchIds: [seeded.branch.id] },
    ): Promise<Member> => {
      const { principal } = await seedMember(db, { workspaceId, role, ...scope });
      const session = await createSession(db, { workspaceId, principalId: principal.id });
      return { token: session.token, principalId: principal.id, name: principal.displayName };
    };
    director = await member("DIRECTOR", { allBranches: true });
    admin = await member("ADMIN");
    driver = await member("DRIVER");
    finance = await member("FINANCE", { allBranches: true });
    herve = await member("TECHNICIAN");
    paul = await member("TECHNICIAN");
    elsewhere = await member("TECHNICIAN", { branchIds: [yaounde!.id] });
  });

  afterAll(async () => {
    await ctx.close();
  });

  function post(who: Member, name: string, payload: Record<string, unknown>, envelope: Record<string, unknown> = {}) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${who.token}` },
      payload: {
        version: 1,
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

  const act = (who: Member, issueId: string, action: string, expectedVersion?: number) =>
    post(who, "take-issue", { issueId, action }, expectedVersion === undefined ? {} : { expectedVersion });

  async function reported(): Promise<{ assetId: string; issueId: string }> {
    const assetId = await seedAsset(ctx.app, director.token);
    const issueId = randomUUID();
    const response = await post(driver, "report-issue", {
      issueId,
      assetId,
      description: "Freins qui grincent",
      safetyCritical: false,
    });
    expect(response.statusCode).toBe(200);
    return { assetId, issueId };
  }

  const issueRow = async (issueId: string) =>
    (await db.select().from(operationalIssues).where(eq(operationalIssues.id, issueId)))[0]!;

  const eventTypes = async (issueId: string) =>
    (
      await db
        .select({ eventType: auditEvents.eventType })
        .from(auditEvents)
        .where(eq(auditEvents.entityId, issueId))
        .orderBy(asc(auditEvents.occurredAt), asc(auditEvents.id))
    ).map((event) => event.eventType);

  it("puts whoever taps on the problem, without the version they saw", async () => {
    for (const who of [herve, admin, director]) {
      const { issueId } = await reported();
      const response = await act(who, issueId, "TAKE");
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ recordId: issueId, rowVersion: 2 });
      const row = await issueRow(issueId);
      expect(row).toMatchObject({ takenByPrincipalId: who.principalId, status: "OPEN", rowVersion: 2 });
      expect(row.takenAt).toBeInstanceOf(Date);
    }
  });

  it("refuses the roles that do not repair, and a technician of another branch", async () => {
    const { issueId } = await reported();
    for (const who of [driver, finance]) {
      const response = await act(who, issueId, "TAKE");
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
    }
    expect((await act(elsewhere, issueId, "TAKE")).statusCode).toBe(403);
    expect(await issueRow(issueId)).toMatchObject({ takenByPrincipalId: null, rowVersion: 1 });
  });

  it("keeps the first of two people who tap at once, and names them to the other", async () => {
    const { issueId } = await reported();
    const people = [herve, paul];
    const answers = await Promise.all(people.map((who) => act(who, issueId, "TAKE")));
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    const winner = people[answers.findIndex((answer) => answer.statusCode === 200)]!;
    expect(answers.find((answer) => answer.statusCode === 409)!.json()).toMatchObject({
      error: { code: "ISSUE_ALREADY_TAKEN", metadata: { takenBy: winner.name, takenByYou: false } },
    });
    expect(await issueRow(issueId)).toMatchObject({ takenByPrincipalId: winner.principalId, rowVersion: 2 });
    expect(await eventTypes(issueId)).toEqual(["operational_issue.reported", "operational_issue.taken"]);
  });

  it("lets a colleague take over from what they saw, and records both people", async () => {
    const { issueId } = await reported();
    await act(herve, issueId, "TAKE");
    expect((await act(paul, issueId, "TAKE_OVER")).json()).toMatchObject({
      error: { code: "EXPECTED_VERSION_REQUIRED" },
    });
    expect((await act(paul, issueId, "TAKE_OVER", 1)).json()).toMatchObject({ error: { code: "VERSION_CONFLICT" } });

    expect((await act(paul, issueId, "TAKE_OVER", 2)).statusCode).toBe(200);
    expect(await issueRow(issueId)).toMatchObject({ takenByPrincipalId: paul.principalId, rowVersion: 3 });
    const [event] = (
      await db.select().from(auditEvents).where(eq(auditEvents.entityId, issueId))
    ).filter((row) => row.eventType === "operational_issue.taken_over");
    expect(event).toMatchObject({
      actorPrincipalId: paul.principalId,
      beforeState: { takenByPrincipalId: herve.principalId },
      afterState: { takenByPrincipalId: paul.principalId },
    });

    const diff = await ctx.app.inject({
      method: "GET",
      url: `/v1/history/operational_issue/${issueId}/${event!.id}`,
      headers: { authorization: `Bearer ${director.token}` },
    });
    expect(JSON.stringify(diff.json())).toContain(herve.name);
    expect(JSON.stringify(diff.json())).not.toContain(herve.principalId);
  });

  it("lets only the person on it let go, then anyone take it again", async () => {
    const { issueId } = await reported();
    await act(herve, issueId, "TAKE");
    expect((await act(paul, issueId, "LET_GO")).json()).toMatchObject({ error: { code: "ISSUE_NOT_YOURS" } });
    expect((await act(herve, issueId, "LET_GO")).statusCode).toBe(200);
    expect(await issueRow(issueId)).toMatchObject({ takenByPrincipalId: null, takenAt: null });
    expect((await act(paul, issueId, "TAKE")).statusCode).toBe(200);
    expect(await eventTypes(issueId)).toEqual([
      "operational_issue.reported",
      "operational_issue.taken",
      "operational_issue.let_go",
      "operational_issue.taken",
    ]);
  });

  it("says so when it is already yours, and refuses a closed problem or an unknown action", async () => {
    const { issueId } = await reported();
    await act(herve, issueId, "TAKE");
    expect((await act(herve, issueId, "TAKE")).json()).toMatchObject({
      error: { code: "ISSUE_ALREADY_TAKEN", metadata: { takenByYou: true } },
    });
    expect((await act(herve, issueId, "RESERVE")).statusCode).toBe(400);
    expect((await post(herve, "resolve-issue", { issueId }, { expectedVersion: 2 })).statusCode).toBe(200);
    expect((await act(paul, issueId, "TAKE")).json()).toMatchObject({
      error: { code: "INVALID_STATE_TRANSITION", metadata: { from: "RESOLVED" } },
    });
  });

  it("puts whoever plans the repair on the problem, and leaves them there when they already are", async () => {
    const { assetId, issueId } = await reported();
    const plan = () =>
      post(herve, "create-work-order", {
        workOrderId: randomUUID(),
        assetId,
        issueId,
        description: "Plaquettes",
        expectedCostMinor: 20_000,
      });
    expect((await plan()).statusCode).toBe(200);
    const row = await issueRow(issueId);
    expect(row).toMatchObject({ takenByPrincipalId: herve.principalId, rowVersion: 2 });
    await plan();
    expect(await issueRow(issueId)).toMatchObject({ takenAt: row.takenAt, rowVersion: 2 });
  });
});
