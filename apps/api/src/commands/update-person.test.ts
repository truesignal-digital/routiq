import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, branches, persons } from "../db/schema.js";
import { apiClient, seedActor, type Actor } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedWorkspace } from "../test/seed.js";

describe("update-person.v1 (#887)", () => {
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
    const added = await ctx.db
      .insert(branches)
      .values([
        { workspaceId, code: "YDE", name: "Yaoundé" },
        { workspaceId, code: "KRI", name: "Kribi", active: false },
      ])
      .returning();
    yaounde = added.find((branch) => branch.code === "YDE")!.id;
    director = await seedActor(ctx.db, { workspaceId, role: "DIRECTOR" });
    adminDouala = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function register(displayName: string, extra: Record<string, unknown> = {}) {
    const personId = randomUUID();
    await api.ok(director.token, "register-person", { personId, displayName, branchCode: "DLA", ...extra });
    return personId;
  }

  const update = (actor: Actor, personId: string, changes: Record<string, unknown>, expectedVersion = 1) =>
    api.send(actor.token, "update-person", { personId, ...changes }, { expectedVersion });

  async function row(personId: string) {
    const [found] = await ctx.db.select().from(persons).where(eq(persons.id, personId));
    return found!;
  }

  it("corrects the details, clears what is sent empty and leaves the rest", async () => {
    const personId = await register("Paul Mbarga", { phone: "677000000", personCode: "CH-1", defaultRole: "DRIVER" });
    const reply = await update(director, personId, { displayName: " Paul Mbarga Junior ", phone: null });
    expect(reply).toMatchObject({ status: 200, body: { recordId: personId, rowVersion: 2 } });
    expect(await row(personId)).toMatchObject({
      displayName: "Paul Mbarga Junior",
      phone: null,
      personCode: "CH-1",
      defaultRole: "DRIVER",
      branchId: douala,
    });
    const [event] = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, reply.body.commandId!));
    expect(event).toMatchObject({
      eventType: "person.updated",
      changedFields: ["displayName", "phone", "rowVersion"],
      beforeState: { displayName: "Paul Mbarga", phone: "677000000" },
    });
  });

  it("moves a person to another branch, and marks one who left inactive", async () => {
    const personId = await register("Jean Fouda");
    expect((await update(director, personId, { branchCode: "YDE" })).status).toBe(200);
    expect((await row(personId)).branchId).toBe(yaounde);
    expect((await update(director, personId, { active: false }, 2)).status).toBe(200);
    expect((await row(personId)).active).toBe(false);
  });

  it("refuses a closed branch, a staff number already taken and a stale version", async () => {
    await register("Titulaire", { personCode: "CH-77" });
    const personId = await register("Autre");
    expect(await update(director, personId, { branchCode: "KRI" })).toMatchObject({
      status: 422,
      body: { error: { code: "BRANCH_INACTIVE" } },
    });
    expect(await update(director, personId, { personCode: "CH-77" })).toMatchObject({
      status: 409,
      body: { error: { code: "PERSON_CODE_TAKEN" } },
    });
    expect(await update(director, personId, { displayName: "X" }, 9)).toMatchObject({
      status: 409,
      body: { error: { code: "VERSION_CONFLICT" } },
    });
    expect((await row(personId)).rowVersion).toBe(1);
  });

  it("needs a version and something to change", async () => {
    const personId = await register("Sans changement");
    expect((await update(director, personId, {})).status).toBe(400);
    const unversioned = await api.send(director.token, "update-person", { personId, displayName: "Y" });
    expect(unversioned).toMatchObject({ status: 400, body: { error: { code: "EXPECTED_VERSION_REQUIRED" } } });
  });

  describe("who may not", () => {
    it("an Administrator reaches neither a person of another branch nor a branch they do not run", async () => {
      const own = await register("De Douala");
      const elsewhere = await register("De Yaoundé", { branchCode: "YDE" });
      expect((await update(adminDouala, own, { phone: "699000000" })).status).toBe(200);
      const send = await update(adminDouala, own, { branchCode: "YDE" }, 2);
      expect(send).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
      const take = await update(adminDouala, elsewhere, { branchCode: "DLA" });
      expect(take).toMatchObject({ status: 403, body: { error: { code: "ROLE_FORBIDDEN" } } });
      expect((await row(own)).branchId).toBe(douala);
      expect((await row(elsewhere)).branchId).toBe(yaounde);
    });

    it("no other role corrects a person", async () => {
      const personId = await register("Intouchable");
      for (const role of ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
        const actor = await seedActor(ctx.db, { workspaceId, role });
        expect((await update(actor, personId, { displayName: "Non" })).status, role).toBe(403);
      }
    });
  });

  it("shows the phone only to those who may correct it, and finds a staff number", async () => {
    await register("Cherché", { personCode: "ZZ-9", phone: "655123456", defaultRole: "CLERK" });
    const cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    const found = async (actor: Actor, query: string) =>
      ((await api.get(actor.token, `/v1/persons?${query}`)).body as { items: Array<Record<string, unknown>> }).items;
    expect(await found(director, "search=zz-9")).toMatchObject([{ displayName: "Cherché", phone: "655123456" }]);
    expect((await found(cashier, "search=zz-9"))[0]).not.toHaveProperty("phone");
    expect((await found(director, "defaultRole=CLERK")).map((item) => item["displayName"])).toEqual(["Cherché"]);
  });
});
