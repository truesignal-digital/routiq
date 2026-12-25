import { randomUUID } from "node:crypto";
import { notificationCountResponse, notificationsResponse } from "@routiq/contracts";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditEvents, branches, memberships, notifications } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedAsset, seedWorkspace } from "../test/seed.js";
import { setModule } from "../test/vendor.js";

const ABOVE_LIMIT = 400_000;

/** The bell (#756): each member's own notices, their count, and marking them read. */
describe("GET /v1/notifications and mark-notifications-read", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let doualaId: string;
  let yaoundeId: string;
  let director: Actor;
  let admin: Actor;
  let technician: Actor;
  let truck: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
  });

  // A company of its own per test, so each count starts from nothing.
  beforeEach(async () => {
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    doualaId = seeded.branch.id;
    const [yaounde] = await ctx.db.insert(branches).values({ workspaceId, code: "YDE", name: "Yaoundé" }).returning();
    yaoundeId = yaounde!.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR", displayName: "Direction Akwa" });
    admin = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [doualaId] });
    technician = await seedActor(ctx.db, { workspaceId, role: "TECHNICIAN" });
    truck = await seedAsset(ctx.app, director.token, { assetCode: "VH003" });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function list(actor: Actor) {
    const reply = await api.get(actor.token, "/v1/notifications");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return notificationsResponse.parse(reply.body).items;
  }

  async function unread(actor: Actor) {
    const reply = await api.get(actor.token, "/v1/notifications/count");
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    return notificationCountResponse.parse(reply.body).unread;
  }

  async function ask(description: string) {
    const workOrderId = randomUUID();
    await api.ok(technician.token, "create-work-order", {
      workOrderId,
      assetId: truck,
      description,
      expectedCostMinor: ABOVE_LIMIT,
    });
    return workOrderId;
  }

  const read = (actor: Actor, notificationId: string, andOlder = false) =>
    api.send(actor.token, "mark-notifications-read", { notificationId, andOlder });

  it("lists the caller's own notices, newest first, with who acted and why", async () => {
    const first = await ask("Embrayage");
    const second = await ask("Radiateur");
    expect((await list(director)).map((item) => [item.entityId, item.event, item.status])).toEqual([
      [second, "WORK_ORDER_WAITING", "UNREAD"],
      [first, "WORK_ORDER_WAITING", "UNREAD"],
    ]);
    expect(await list(technician)).toEqual([]);

    await api.ok(director.token, "reject-work-order", { workOrderId: first, reason: "Trop cher" }, { expectedVersion: 1 });
    expect(await list(technician)).toMatchObject([
      {
        event: "WORK_ORDER_REFUSED",
        entityId: first,
        actorName: "Direction Akwa",
        status: "UNREAD",
        facts: { assetCode: "VH003", description: "Embrayage", reason: "Trop cher" },
      },
    ]);
    // Answered by the Director: it stays in the list, marked, and leaves the count.
    expect((await list(admin)).map((item) => item.status)).toEqual(["UNREAD", "SETTLED"]);
    expect([await unread(director), await unread(admin), await unread(technician)]).toEqual([1, 1, 1]);
  });

  it("marks one as read, then everything up to the newest shown, and only the caller's own", async () => {
    await ask("Embrayage");
    await ask("Radiateur");
    await ask("Alternateur");
    const [newest, middle] = await list(director);
    expect((await read(director, middle!.id)).status).toBe(200);
    expect((await list(director)).map((item) => item.status)).toEqual(["UNREAD", "READ", "UNREAD"]);
    expect(await unread(director)).toBe(2);
    expect(await unread(admin)).toBe(3);

    // Arrived after the list was shown, so "read all" leaves it.
    await ask("Pont arrière");
    expect((await read(director, newest!.id, true)).status).toBe(200);
    expect((await list(director)).map((item) => item.status)).toEqual(["UNREAD", "READ", "READ", "READ"]);
    expect(await unread(director)).toBe(1);

    // A second tab says the same thing: accepted, nothing moves.
    expect((await read(director, newest!.id, true)).status).toBe(200);
    expect(await unread(director)).toBe(1);
  });

  it("keeps a trace of each reading", async () => {
    await ask("Embrayage");
    const [item] = await list(director);
    const { body } = await read(director, item!.id);
    const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, body.commandId!));
    expect(events).toMatchObject([
      { eventType: "notification.read", entityId: item!.id, actorPrincipalId: director.principalId },
    ]);
  });

  it("answers another person's notice as one that does not exist", async () => {
    await ask("Embrayage");
    const [theirs] = await list(admin);
    const reply = await read(director, theirs!.id, true);
    expect(reply.status).toBe(422);
    expect(reply.body.error).toMatchObject({ code: "REFERENCE_NOT_FOUND" });
    expect([await unread(admin), await unread(director)]).toEqual([1, 1]);
  });

  it("stops showing what the reader may no longer see: another branch, a lost role, a module turned off", async () => {
    await ask("Embrayage");
    expect(await unread(admin)).toBe(1);

    await ctx.db.update(memberships).set({ branchIds: [yaoundeId] }).where(eq(memberships.id, admin.membershipId));
    expect([await unread(admin), (await list(admin)).length]).toEqual([0, 0]);

    await ctx.db.update(memberships).set({ role: "FINANCE" }).where(eq(memberships.id, director.membershipId));
    expect([await unread(director), (await list(director)).length]).toEqual([0, 0]);
    await ctx.db.update(memberships).set({ role: "DIRECTOR" }).where(eq(memberships.id, director.membershipId));
    expect(await unread(director)).toBe(1);

    await setModule(ctx.db, workspaceId, "MAINTENANCE", false);
    expect([await unread(director), (await list(director)).length]).toEqual([0, 0]);
  });

  it("lets the app change only when a notice was read or settled", async () => {
    await ask("Embrayage");
    const [row] = await ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.workspaceId, workspaceId), eq(notifications.membershipId, director.membershipId)));
    const attempt = (work: "facts" | "delete") =>
      ctx.runtimeDb.transaction(async (tx) => {
        await tx.execute(`select set_config('app.workspace_id', '${workspaceId}', true)`);
        const mine = eq(notifications.id, row!.id);
        if (work === "facts") await tx.update(notifications).set({ facts: {} }).where(mine);
        else await tx.delete(notifications).where(mine);
      });
    for (const work of ["facts", "delete"] as const) {
      await expect(attempt(work)).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  });
});
