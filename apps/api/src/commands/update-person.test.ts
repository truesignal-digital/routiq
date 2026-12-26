import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, branches, memberships, persons } from "../db/schema.js";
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

  describe("with their login, saved together or not at all", () => {
    async function linked(displayName: string) {
      const personId = await register(displayName);
      const login = await seedActor(ctx.db, { workspaceId, role: "DRIVER", branchIds: [douala] });
      await api.ok(director.token, "link-person-login", { personId, principalId: login.principalId }, { expectedVersion: 1 });
      return { personId, login };
    }
    const access = async ({ membershipId }: Actor) => {
      const [found] = await ctx.db.select().from(memberships).where(eq(memberships.id, membershipId));
      return { branchIds: found!.branchIds, rowVersion: found!.rowVersion };
    };
    const moveBoth = (actor: Actor, personId: string, login: Actor, versions = { person: 2, login: 1 }) =>
      update(
        actor,
        personId,
        {
          branchCode: "YDE",
          login: { principalId: login.principalId, branchScope: [yaounde], expectedVersion: versions.login },
        },
        versions.person,
      );

    it("moves both, with one history line for each, and both reads agree", async () => {
      const { personId, login } = await linked("Deux à la fois");
      const reply = await moveBoth(director, personId, login);
      expect(reply).toMatchObject({ status: 200, body: { recordId: personId, rowVersion: 3 } });
      expect((await row(personId)).branchId).toBe(yaounde);
      expect(await access(login)).toEqual({ branchIds: [yaounde], rowVersion: 2 });
      const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, reply.body.commandId!));
      expect(events.map((event) => event.eventType).sort()).toEqual(["member.role-updated", "person.updated"]);

      const people = (await api.get(director.token, "/v1/persons")).body as { items: Array<{ id: string }> };
      expect(people.items.find(({ id }) => id === personId)).toMatchObject({
        branchId: yaounde,
        rowVersion: 3,
        login: { branchScope: [yaounde], rowVersion: 2 },
      });
      const members = (await api.get(director.token, "/v1/members?limit=100")).body as { items: Array<{ principalId: string }> };
      expect(members.items.find(({ principalId }) => principalId === login.principalId)).toMatchObject({
        branchScope: [yaounde],
        rowVersion: 2,
        person: { id: personId, branchId: yaounde, rowVersion: 3 },
      });
    });

    it("saves neither when either one changed meanwhile", async () => {
      const { personId, login } = await linked("Modifié ailleurs");
      for (const versions of [
        { person: 9, login: 1 },
        { person: 2, login: 9 },
      ]) {
        expect(await moveBoth(director, personId, login, versions)).toMatchObject({
          status: 409,
          body: { error: { code: "VERSION_CONFLICT" } },
        });
        expect((await row(personId)).branchId).toBe(douala);
        expect(await access(login)).toEqual({ branchIds: [douala], rowVersion: 1 });
      }
    });

    it("saves neither for an Administrator of one branch, whichever half leaves it", async () => {
      const { personId, login } = await linked("Hors de portée");
      expect(await moveBoth(adminDouala, personId, login)).toMatchObject({
        status: 403,
        body: { error: { code: "ROLE_FORBIDDEN" } },
      });
      const widen = await update(
        adminDouala,
        personId,
        { phone: "699111111", login: { principalId: login.principalId, branchScope: [douala, yaounde], expectedVersion: 1 } },
        2,
      );
      expect(widen).toMatchObject({ status: 403, body: { error: { code: "MEMBER_BRANCH_OUT_OF_SCOPE" } } });
      expect(await row(personId)).toMatchObject({ branchId: douala, phone: null });
      expect(await access(login)).toEqual({ branchIds: [douala], rowVersion: 1 });
    });

    it("saves neither when the login may not be changed by this member", async () => {
      const personId = await register("Une Administratrice");
      const login = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });
      await api.ok(director.token, "link-person-login", { personId, principalId: login.principalId }, { expectedVersion: 1 });
      const both = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala, yaounde] });
      expect((await moveBoth(both, personId, login)).status).toBe(403);
      expect((await moveBoth(login, personId, login)).status).toBe(403);
      expect((await row(personId)).branchId).toBe(douala);
    });

    it("switches the login off when they leave, and their session ends with it", async () => {
      const { personId, login } = await linked("Partie en décembre");
      expect((await api.get(login.token, "/v1/me")).status).toBe(200);
      const reply = await update(
        director,
        personId,
        { active: false, login: { principalId: login.principalId, active: false, expectedVersion: 1 } },
        2,
      );
      expect(reply).toMatchObject({ status: 200, body: { rowVersion: 3 } });
      expect((await row(personId)).active).toBe(false);
      const [member] = await ctx.db.select().from(memberships).where(eq(memberships.id, login.membershipId));
      expect(member!.deactivatedAt).not.toBeNull();
      expect((await api.get(login.token, "/v1/me")).status).toBe(401);
      const events = await ctx.db.select().from(auditEvents).where(eq(auditEvents.commandId, reply.body.commandId!));
      expect(events.map((event) => event.eventType).sort()).toEqual(["member.deactivated", "person.updated"]);
    });

    it("warns when they leave and their login still signs in", async () => {
      const { personId, login } = await linked("Parti sans prévenir");
      const reply = await update(director, personId, { active: false }, 2);
      expect(reply).toMatchObject({ status: 200, body: { warnings: ["PERSON_LOGIN_STILL_ACTIVE"] } });
      expect((await api.get(login.token, "/v1/me")).status).toBe(200);
      const again = await update(director, personId, { phone: "677111222" }, 3);
      expect(again).toMatchObject({ status: 200, body: { warnings: [] } });
    });

    it("gives both the corrected name", async () => {
      const { personId, login } = await linked("Paul Esomba");
      const displayName = "Paul Essomba";
      const reply = await update(
        director,
        personId,
        { displayName, login: { principalId: login.principalId, displayName, expectedVersion: 1 } },
        2,
      );
      expect(reply.status).toBe(200);
      expect((await row(personId)).displayName).toBe(displayName);
      const members = (await api.get(director.token, "/v1/members?limit=100")).body as { items: Array<{ principalId: string }> };
      expect(members.items.find(({ principalId }) => principalId === login.principalId)).toMatchObject({ displayName });
    });

    it("switches off neither when the login is out of this member's hands", async () => {
      const personId = await register("Un collègue");
      const login = await seedActor(ctx.db, { workspaceId, role: "ADMIN", branchIds: [douala] });
      await api.ok(director.token, "link-person-login", { personId, principalId: login.principalId }, { expectedVersion: 1 });
      const leave = { active: false, login: { principalId: login.principalId, active: false, expectedVersion: 1 } };
      expect((await update(adminDouala, personId, leave, 2)).status).toBe(403);
      expect((await row(personId)).active).toBe(true);
    });

    it("refuses a login that is not theirs", async () => {
      const { login } = await linked("Titulaire du compte");
      const personId = await register("Sans connexion");
      expect(await moveBoth(director, personId, login, { person: 1, login: 1 })).toMatchObject({
        status: 422,
        body: { error: { code: "REFERENCE_NOT_FOUND" } },
      });
      expect((await row(personId)).branchId).toBe(douala);
      expect(await access(login)).toEqual({ branchIds: [douala], rowVersion: 1 });
    });
  });

  it("shows the phone only to those who may correct it, and finds a staff number", async () => {
    await register("Cherché", { personCode: "ZZ-9", phone: "655123456", defaultRole: "CLERK" });
    const cashier = await seedActor(ctx.db, { workspaceId, role: "CASHIER" });
    const found = async (actor: Actor, query: string) =>
      ((await api.get(actor.token, `/v1/persons?${query}`)).body as { items: Array<Record<string, unknown>> }).items;
    expect(await found(director, "search=zz-9")).toMatchObject([{ displayName: "Cherché", phone: "655123456" }]);
    expect((await found(cashier, "search=zz-9"))[0]).not.toHaveProperty("phone");

    const personId = (await found(director, "search=zz-9"))[0]!["id"] as string;
    expect((await update(director, personId, { phone: "655999999" })).status).toBe(200);
    const history = await api.get(director.token, `/v1/history/person/${personId}`);
    expect(JSON.stringify(history.body)).toContain("655999999");
    for (const role of ["FINANCE", "CASHIER", "TECHNICIAN", "DRIVER"] as const) {
      const actor = await seedActor(ctx.db, { workspaceId, role });
      expect((await api.get(actor.token, `/v1/history/person/${personId}`)).status, role).toBe(404);
    }
    expect((await found(director, "defaultRole=CLERK")).map((item) => item["displayName"])).toEqual(["Cherché"]);
  });
});
