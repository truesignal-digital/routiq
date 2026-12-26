import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, branches, memberships, principals } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";

/**
 * update-member-role.v3 (#887): the name, the role and the branches of a
 * member, corrected in one command. ADR-0009 decides who may; a move holds from
 * the moved person's next request, on the session they already have open.
 */
describe("update-member-role.v3 (#887)", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let api: ReturnType<typeof apiClient>;
  let workspaceId: string;
  let douala: string;
  let yaounde: string;
  let director: Actor;
  let adminDouala: Actor;

  beforeAll(async () => {
    ctx = await createTestApp();
    api = apiClient(ctx.app);
    const seeded = await seedWorkspace(ctx.db);
    workspaceId = seeded.workspace.id;
    douala = seeded.branch.id;
    const [second] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: "YDE", name: "Yaoundé" })
      .returning();
    yaounde = second!.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    adminDouala = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });
  });

  afterAll(async () => {
    await ctx.close();
  });

  const update = (actor: Actor, principalId: string, changes: Record<string, unknown>, expectedVersion = 1) =>
    api.send(actor.token, "update-member-role", { principalId, ...changes }, { expectedVersion }, 3);

  async function nameOf(principalId: string) {
    const [row] = await ctx.db.select().from(principals).where(eq(principals.id, principalId));
    return row?.displayName;
  }

  async function registerPerson(actor: Actor, displayName: string, branchCode: string) {
    const personId = randomUUID();
    return api.send(actor.token, "register-person", { personId, displayName, branchCode });
  }

  async function visiblePeople(actor: Actor): Promise<string[]> {
    const reply = await api.get(actor.token, "/v1/persons");
    expect(reply.status).toBe(200);
    return (reply.body as { items: Array<{ displayName: string }> }).items.map((item) => item.displayName);
  }

  it("moves someone from the next request of the session they already have open", async () => {
    await registerPerson(director, "Chauffeur de Douala", "DLA");
    await registerPerson(director, "Chauffeur de Yaoundé", "YDE");
    const herve = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });

    const before = await visiblePeople(herve);
    expect(before).toContain("Chauffeur de Douala");
    expect(before).not.toContain("Chauffeur de Yaoundé");
    const oldWork = await registerPerson(herve, "Inscrit avant le départ", "DLA");
    expect(oldWork.status).toBe(200);

    expect((await update(director, herve.principalId, { branchScope: [yaounde] })).status).toBe(200);

    const after = await visiblePeople(herve);
    expect(after).toContain("Chauffeur de Yaoundé");
    expect(after).not.toContain("Chauffeur de Douala");
    const refused = await registerPerson(herve, "Inscrit trop tard", "DLA");
    expect(refused.status).toBe(403);
    expect((await registerPerson(herve, "Inscrit à Yaoundé", "YDE")).status).toBe(200);

    // What they did in Douala stays theirs, in Douala.
    const [trail] = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.commandId, oldWork.body.commandId!));
    expect(trail).toMatchObject({
      actorPrincipalId: herve.principalId,
      afterState: { displayName: "Inscrit avant le départ", branchId: douala },
    });
  });

  it("corrects the name on the login and keeps the old one in the trail", async () => {
    const member = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
    const reply = await update(director, member.principalId, { displayName: "  Hervé Nkolo " });
    expect(reply).toMatchObject({ status: 200, body: { rowVersion: 2 } });
    expect(await nameOf(member.principalId)).toBe("Hervé Nkolo");

    const [event] = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.commandId, reply.body.commandId!));
    expect(event).toMatchObject({
      eventType: "member.renamed",
      changedFields: ["displayName"],
      beforeState: { displayName: member.displayName, role: "DRIVER" },
      afterState: { displayName: "Hervé Nkolo", role: "DRIVER" },
    });
    // Their open session answers with the new name.
    const me = await api.get(member.token, "/v1/me");
    expect(JSON.stringify(me.body)).toContain("Hervé Nkolo");
  });

  it("changes the name, the role and the branches together, under one receipt", async () => {
    const member = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
    const reply = await update(director, member.principalId, {
      displayName: "Awa Biya",
      role: "CASHIER",
      branchScope: [yaounde],
    });
    expect(reply.status).toBe(200);
    const [event] = await ctx.db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.commandId, reply.body.commandId!));
    expect(event).toMatchObject({
      eventType: "member.role-updated",
      changedFields: ["displayName", "role", "branchScope"],
      afterState: { displayName: "Awa Biya", role: "CASHIER", branchScope: [yaounde] },
    });
  });

  it("writes no name when somebody else changed the member first", async () => {
    const member = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
    expect((await update(director, member.principalId, { role: "CASHIER" })).status).toBe(200);
    const stale = await update(director, member.principalId, { displayName: "Trop tard" });
    expect(stale).toMatchObject({ status: 409, body: { error: { code: "VERSION_CONFLICT" } } });
    expect(await nameOf(member.principalId)).toBe(member.displayName);
  });

  it("refuses a change of nothing and a blank name", async () => {
    const member = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
    expect((await update(director, member.principalId, {})).status).toBe(400);
    expect((await update(director, member.principalId, { displayName: "   " })).status).toBe(400);
  });

  describe("who may not", () => {
    it("an Administrator renames their own branch's driver and nobody beyond it", async () => {
      const own = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
      const elsewhere = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [yaounde] });
      const everywhere = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
      const peer = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });

      expect((await update(adminDouala, own.principalId, { displayName: "Corrigé" })).status).toBe(200);
      for (const [target, code] of [
        [elsewhere, "MEMBER_BRANCH_OUT_OF_SCOPE"],
        [everywhere, "MEMBER_BRANCH_OUT_OF_SCOPE"],
        [peer, "MEMBER_ROLE_NOT_GRANTABLE"],
        [director, "MEMBER_ROLE_NOT_GRANTABLE"],
      ] as const) {
        const reply = await update(adminDouala, target.principalId, { displayName: "Pirate" });
        expect(reply).toMatchObject({ status: 403, body: { error: { code } } });
        expect(await nameOf(target.principalId)).toBe(target.displayName);
      }
    });

    it("an Administrator cannot send someone to a branch they do not run", async () => {
      const own = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
      const reply = await update(adminDouala, own.principalId, { branchScope: [yaounde] });
      expect(reply).toMatchObject({ status: 403, body: { error: { code: "MEMBER_BRANCH_OUT_OF_SCOPE" } } });
      const [row] = await ctx.db
        .select()
        .from(memberships)
        .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.principalId, own.principalId)));
      expect(row?.branchIds).toEqual([douala]);
    });

    it("nobody changes themselves, and the other roles change nobody", async () => {
      const self = await update(director, director.principalId, { displayName: "Moi" });
      expect(self).toMatchObject({ status: 422, body: { error: { code: "SELF_ROLE_CHANGE" } } });
      const target = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
      for (const role of ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
        const actor = await seedActor(ctx.db, { workspaceId, role, branchIds: [douala] });
        const reply = await update(actor, target.principalId, { displayName: "Non" });
        expect(reply, role).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
      }
    });

    it("a member of another company is not found", async () => {
      const other = await seedWorkspace(ctx.db);
      const stranger = await seedActor(ctx.db, { workspaceId: other.workspace.id, role: "DRIVER" });
      const reply = await update(director, stranger.principalId, { displayName: "Volé" });
      expect(reply).toMatchObject({ status: 422, body: { error: { code: "REFERENCE_NOT_FOUND" } } });
      expect(await nameOf(stranger.principalId)).toBe(stranger.displayName);
    });
  });
});
