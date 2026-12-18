import { randomUUID } from "node:crypto";
import type { DashboardRowData, MyDashboardsResponse, Role } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { auditEvents, dashboards } from "../db/schema.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";

/**
 * #770 slice 2: each ledger reader keeps their own dashboards, saved through
 * save-my-dashboard and remove-my-dashboard, audited, and read back from
 * GET /v1/dashboards/mine on any device. Nobody sees or changes another's.
 */
describe("my dashboards (#770)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  const tokens = {} as Record<Role | "DIRECTOR_2", string>;

  beforeAll(async () => {
    ctx = await createTestApp();
    workspaceId = (await seedWorkspace(ctx.db)).workspace.id;
    for (const role of ["DIRECTOR", "ADMIN", "FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const member = await seedMember(ctx.db, { workspaceId, role, allBranches: true });
      tokens[role] = (await createSession(ctx.db, { workspaceId, principalId: member.principal.id })).token;
    }
    const other = await seedMember(ctx.db, { workspaceId, role: "DIRECTOR", allBranches: true });
    tokens.DIRECTOR_2 = (await createSession(ctx.db, { workspaceId, principalId: other.principal.id })).token;
  });

  afterAll(async () => {
    await ctx.close();
  });

  const rowsA: DashboardRowData[] = [
    { layout: "halves", widgets: ["todo", "comingUp"] },
    { layout: "full", widgets: ["vehicles"] },
  ];
  const rowsB: DashboardRowData[] = [{ layout: "full", widgets: ["summary"] }];

  function command(token: string, name: string, payload: Record<string, unknown>, expectedVersion?: number) {
    return ctx.app.inject({
      method: "POST",
      url: `/v1/commands/${name}`,
      headers: { authorization: `Bearer ${token}` },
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
  }

  const save = (token: string, dashboardId: string, name: string, rows: unknown, expectedVersion?: number) =>
    command(token, "save-my-dashboard", { dashboardId, name, rows }, expectedVersion);
  const remove = (token: string, dashboardId: string, expectedVersion?: number) =>
    command(token, "remove-my-dashboard", { dashboardId }, expectedVersion);

  async function mine(token: string): Promise<MyDashboardsResponse["dashboards"]> {
    const response = await ctx.app.inject({
      method: "GET",
      url: "/v1/dashboards/mine",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    return (response.json() as MyDashboardsResponse).dashboards;
  }

  const audit = (commandId: string) =>
    ctx.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.workspaceId, workspaceId), eq(auditEvents.commandId, commandId)));

  const first = randomUUID();

  it("starts every person with no dashboards of their own", async () => {
    expect(await mine(tokens.DIRECTOR)).toEqual([]);
  });

  it("saves a new dashboard over version 0 (none yet) as version 1, audited, and reads it back", async () => {
    const response = await save(tokens.DIRECTOR, first, "  My week  ", rowsA, 0);
    expect(response.statusCode, response.body).toBe(200);
    const { commandId } = response.json() as { commandId: string };

    expect(await mine(tokens.DIRECTOR)).toEqual([{ id: first, name: "My week", rows: rowsA, version: 1 }]);
    const [row] = await ctx.db.select().from(dashboards).where(eq(dashboards.id, first));
    expect(row).toMatchObject({ workspaceId, createdByCommandId: commandId, updatedByCommandId: commandId, removedAt: null });
    expect(await audit(commandId)).toEqual([
      expect.objectContaining({
        eventType: "dashboard.created",
        entityType: "dashboard",
        entityId: first,
        afterState: { name: "My week", rows: rowsA },
        changedFields: ["name", "rows"],
      }),
    ]);
  });

  it("changes it over the version last read, and refuses a missing or stale one", async () => {
    const missing = await save(tokens.DIRECTOR, first, "My week", rowsB);
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ error: { code: "EXPECTED_VERSION_REQUIRED" } });
    const stale = await save(tokens.DIRECTOR, first, "My week", rowsB, 3);
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: "VERSION_CONFLICT" } });

    const changed = await save(tokens.DIRECTOR, first, "My week", rowsB, 1);
    expect(changed.statusCode).toBe(200);
    const { commandId } = changed.json() as { commandId: string };
    expect(await mine(tokens.DIRECTOR)).toEqual([{ id: first, name: "My week", rows: rowsB, version: 2 }]);
    expect(await audit(commandId)).toEqual([
      expect.objectContaining({
        eventType: "dashboard.changed",
        beforeState: { name: "My week", rows: rowsA },
        afterState: { name: "My week", rows: rowsB },
        changedFields: ["rows"],
      }),
    ]);
  });

  it("writes nothing new when the same dashboard is saved again", async () => {
    const again = await save(tokens.DIRECTOR, first, "My week", rowsB, 2);
    expect(again.statusCode).toBe(200);
    const { commandId } = again.json() as { commandId: string };
    expect((await mine(tokens.DIRECTOR))[0]?.version).toBe(2);
    expect((await audit(commandId)).map((event) => event.eventType)).toEqual(["command.no_change"]);
  });

  it("refuses a row whose widget count does not match its layout, or a widget twice", async () => {
    const wrongCount = await save(tokens.DIRECTOR, randomUUID(), "Bad", [{ layout: "thirds", widgets: ["todo"] }], 0);
    expect(wrongCount.statusCode).toBe(400);
    const twice = await save(
      tokens.DIRECTOR,
      randomUUID(),
      "Bad",
      [
        { layout: "full", widgets: ["todo"] },
        { layout: "full", widgets: ["todo"] },
      ],
      0,
    );
    expect(twice.statusCode).toBe(400);
    const unknown = await save(tokens.DIRECTOR, randomUUID(), "Bad", [{ layout: "full", widgets: ["weather"] }], 0);
    expect(unknown.statusCode).toBe(400);
  });

  it("keeps each person's dashboards their own", async () => {
    expect(await mine(tokens.DIRECTOR_2)).toEqual([]);
    const takeOver = await save(tokens.DIRECTOR_2, first, "Mine now", rowsA, 2);
    expect(takeOver.statusCode).toBe(422);
    expect(takeOver.json()).toMatchObject({ error: { code: "REFERENCE_NOT_FOUND" } });
    const removeOthers = await remove(tokens.DIRECTOR_2, first, 2);
    expect(removeOthers.statusCode).toBe(422);
    expect((await mine(tokens.DIRECTOR))[0]).toMatchObject({ name: "My week", version: 2 });
  });

  it("lets the Administrators and Finance keep their own, and no other role", async () => {
    for (const role of ["ADMIN", "FINANCE"] as const) {
      const id = randomUUID();
      expect((await save(tokens[role], id, `${role} board`, rowsB, 0)).statusCode, role).toBe(200);
      expect(await mine(tokens[role])).toEqual([{ id, name: `${role} board`, rows: rowsB, version: 1 }]);
    }
    for (const role of ["CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const refused = await save(tokens[role], randomUUID(), "Nope", rowsB, 0);
      expect(refused.statusCode, role).toBe(403);
      expect(refused.json()).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
      const read = await ctx.app.inject({
        method: "GET",
        url: "/v1/dashboards/mine",
        headers: { authorization: `Bearer ${tokens[role]}` },
      });
      expect(read.statusCode, role).toBe(403);
    }
  });

  it("removes one, audited, after which it is neither read nor saved", async () => {
    const stale = await remove(tokens.DIRECTOR, first, 1);
    expect(stale.statusCode).toBe(409);
    const removed = await remove(tokens.DIRECTOR, first, 2);
    expect(removed.statusCode).toBe(200);
    const { commandId } = removed.json() as { commandId: string };
    expect(await mine(tokens.DIRECTOR)).toEqual([]);
    expect(await audit(commandId)).toEqual([
      expect.objectContaining({ eventType: "dashboard.removed", beforeState: { name: "My week" }, changedFields: ["removedAt"] }),
    ]);
    expect((await save(tokens.DIRECTOR, first, "Back", rowsA, 3)).statusCode).toBe(422);
    expect((await remove(tokens.DIRECTOR, first, 3)).statusCode).toBe(422);
  });
});
