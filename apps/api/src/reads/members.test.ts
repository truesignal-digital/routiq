import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/local.js";
import { branches, credentials } from "../db/schema.js";
import { apiClient } from "../test/client.js";
import { createTestApp } from "../test/fixture.js";
import { seedMember, seedWorkspace } from "../test/seed.js";

interface MemberRow {
  principalId: string;
  displayName: string;
  username: string | null;
  role: string;
  branchScope: "ALL" | string[];
  status: string;
  rowVersion: number;
  createdAt: string;
}

describe("GET /v1/members", () => {
  let ctx: Awaited<ReturnType<typeof createTestApp>>;
  let workspaceId: string;
  let branchId: string;
  let adminToken: string;
  let opsToken: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    const seeded = await seedWorkspace(ctx.db, `ws-read-${randomUUID().slice(0, 8)}`);
    workspaceId = seeded.workspace.id;
    branchId = seeded.branch.id;

    const admin = await seedMember(ctx.db, {
      workspaceId,
      role: "DIRECTOR",
      allBranches: true,
    });
    adminToken = (
      await createSession(ctx.db, { workspaceId, principalId: admin.principal.id })
    ).token;

    const ops = await seedMember(ctx.db, {
      workspaceId,
      role: "CASHIER",
      allBranches: true,
    });
    opsToken = (
      await createSession(ctx.db, { workspaceId, principalId: ops.principal.id })
    ).token;
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function list(query = "", token = adminToken) {
    return ctx.app.inject({
      method: "GET",
      url: `/v1/members${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
  }

  async function addMember(payload: Record<string, unknown>) {
    return ctx.app.inject({
      method: "POST",
      url: "/v1/commands/add-member",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        version: 2,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `idem-${randomUUID()}`,
          origin: "HUMAN_UI",
        },
        payload,
      },
    });
  }

  it("names the linked staff record, null when there is none or it is outside the reader's branches", async () => {
    const [elsewhere] = await ctx.db.insert(branches).values({ workspaceId, code: "KRI", name: "Kribi" }).returning();
    const [home] = await ctx.db.select().from(branches).where(eq(branches.id, branchId));
    const api = apiClient(ctx.app);
    const driver = async (displayName: string, personBranch?: { code: string }) => {
      const { principal } = await seedMember(ctx.db, { workspaceId, role: "DRIVER", allBranches: false, branchIds: [branchId] });
      const personId = randomUUID();
      if (personBranch !== undefined) {
        await api.ok(adminToken, "register-person", { personId, displayName, branchCode: personBranch.code });
        await api.ok(adminToken, "link-person-login", { personId, principalId: principal.id }, { expectedVersion: 1 });
      }
      return { principalId: principal.id, personId };
    };
    const here = await driver("Ici", home!);
    const away = await driver("Ailleurs", elsewhere!);
    const none = await driver("Personne");
    const admin = await seedMember(ctx.db, { workspaceId, role: "ADMIN", allBranches: false, branchIds: [branchId] });
    const { token } = await createSession(ctx.db, { workspaceId, principalId: admin.principal.id });
    const personOf = async (principalId: string, as?: string) => {
      const { items } = (await list("?limit=100", as)).json() as { items: Array<{ principalId: string; person: unknown }> };
      return items.find((item) => item.principalId === principalId)!.person;
    };

    expect(await personOf(here.principalId, token)).toEqual({ id: here.personId, branchId, rowVersion: 2 });
    expect(await personOf(away.principalId, token)).toBeNull();
    expect(await personOf(away.principalId)).toEqual({ id: away.personId, branchId: elsewhere!.id, rowVersion: 2 });
    expect(await personOf(none.principalId)).toBeNull();
  });

  it("returns members with the fields the Users screen renders", async () => {
    const principalId = randomUUID();
    const username = `read-${randomUUID().slice(0, 8)}`;
    expect(
      (
        await addMember({
          principalId,
          displayName: "Aïcha Moussa",
          username,
          pin: "4821",
          role: "TECHNICIAN",
          branchScope: [branchId],
        })
      ).statusCode,
    ).toBe(200);

    const response = await list();
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: MemberRow[]; nextCursor: string | null };

    const row = body.items.find((item) => item.principalId === principalId);
    expect(row).toMatchObject({
      displayName: "Aïcha Moussa",
      username,
      role: "TECHNICIAN",
      branchScope: [branchId],
      // Their PIN was set for them: they have still to come in and choose one.
      status: "PIN_PENDING",
      rowVersion: 1,
    });
    expect(typeof row?.createdAt).toBe("string");
  });

  it("shows a member who holds no credential with a null username", async () => {
    const bare = await seedMember(ctx.db, {
      workspaceId,
      role: "FINANCE",
      allBranches: true,
    });

    const body = (await list()).json() as { items: MemberRow[] };
    const row = body.items.find((item) => item.principalId === bare.principal.id);
    expect(row).toMatchObject({ username: null, status: "ACTIVE" });
  });

  it("derives LOCKED from a live lockout and lets it lapse on its own", async () => {
    const principalId = randomUUID();
    expect(
      (
        await addMember({
          principalId,
          displayName: "Verrouillé",
          username: `locked-${randomUUID().slice(0, 8)}`,
          pin: "4821",
          role: "DRIVER",
          branchScope: "ALL",
        })
      ).statusCode,
    ).toBe(200);

    const setLock = (lockedUntil: Date | null) =>
      ctx.db
        .update(credentials)
        .set({ lockedUntil })
        .where(
          and(
            eq(credentials.workspaceId, workspaceId),
            eq(credentials.principalId, principalId),
          ),
        );

    await setLock(new Date(Date.now() + 15 * 60 * 1000));
    const locked = (await list()).json() as { items: MemberRow[] };
    expect(
      locked.items.find((item) => item.principalId === principalId)?.status,
    ).toBe("LOCKED");

    // An expired lockout is simply not a lockout — nothing sweeps it.
    await setLock(new Date(Date.now() - 1000));
    const lapsed = (await list()).json() as { items: MemberRow[] };
    expect(
      lapsed.items.find((item) => item.principalId === principalId)?.status,
    ).toBe("PIN_PENDING");

    await ctx.db
      .update(credentials)
      .set({ pinChangeRequired: false })
      .where(and(eq(credentials.workspaceId, workspaceId), eq(credentials.principalId, principalId)));
    const settled = (await list()).json() as { items: MemberRow[] };
    expect(settled.items.find((item) => item.principalId === principalId)?.status).toBe("ACTIVE");
  });

  it("filters by status, role, branch, and name or username", async () => {
    const [other] = await ctx.db
      .insert(branches)
      .values({ workspaceId, code: `F${randomUUID().slice(0, 4).toUpperCase()}`, name: `Filtre ${randomUUID()}` })
      .returning();
    const username = `filtre-${randomUUID().slice(0, 8)}`;
    const add = async (displayName: string, role: string, branchScope: unknown, login = `f-${randomUUID().slice(0, 8)}`) => {
      const principalId = randomUUID();
      const reply = await addMember({ principalId, displayName, username: login, pin: "4821", role, branchScope });
      expect(reply.statusCode).toBe(200);
      return principalId;
    };
    const set = (principalId: string, values: Partial<typeof credentials.$inferInsert>) =>
      ctx.db.update(credentials).set(values).where(eq(credentials.principalId, principalId));
    const here = await add("Filtre Ici", "TECHNICIAN", [branchId], username);
    const there = await add("Filtre Là-bas", "DRIVER", [other!.id]);
    const everywhere = await add("Filtre Partout", "DRIVER", "ALL");
    await set(there, { pinChangeRequired: false });
    await set(everywhere, { lockedUntil: new Date(Date.now() + 60_000) });

    const found = async (query: string) => {
      const reply = await list(`?limit=100&${query}`);
      expect(reply.statusCode, query).toBe(200);
      const ids = (reply.json() as { items: MemberRow[] }).items.map((item) => item.principalId);
      return [here, there, everywhere].filter((id) => ids.includes(id));
    };
    expect(await found("search=filtre")).toEqual([here, there, everywhere]);
    expect(await found(`search=${username.toUpperCase()}`)).toEqual([here]);
    expect(await found("search=%25")).toEqual([]);
    expect(await found("role=DRIVER")).toEqual([there, everywhere]);
    expect(await found(`branchId=${other!.id}`)).toEqual([there, everywhere]);
    expect(await found("status=PIN_PENDING")).toEqual([here]);
    expect(await found("status=ACTIVE")).toEqual([there]);
    expect(await found("status=LOCKED")).toEqual([everywhere]);
    expect(await found("status=DEACTIVATED")).toEqual([]);
    expect((await list("?status=GONE")).statusCode).toBe(400);
  });

  it("hides deactivated members until they are asked for", async () => {
    const principalId = randomUUID();
    expect(
      (
        await addMember({
          principalId,
          displayName: "Parti",
          username: `gone-${randomUUID().slice(0, 8)}`,
          pin: "4821",
          role: "DRIVER",
          branchScope: "ALL",
        })
      ).statusCode,
    ).toBe(200);

    await ctx.app.inject({
      method: "POST",
      url: "/v1/commands/deactivate-member",
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {
        version: 1,
        envelope: {
          commandId: randomUUID(),
          idempotencyKey: `idem-${randomUUID()}`,
          origin: "HUMAN_UI",
        },
        payload: { principalId },
      },
    });

    const hidden = (await list()).json() as { items: MemberRow[] };
    expect(hidden.items.some((item) => item.principalId === principalId)).toBe(false);

    const shown = (await list("?includeDeactivated=true")).json() as {
      items: MemberRow[];
    };
    expect(
      shown.items.find((item) => item.principalId === principalId)?.status,
    ).toBe("DEACTIVATED");

    const former = (await list("?status=DEACTIVATED")).json() as { items: MemberRow[] };
    expect(former.items.map((item) => item.principalId)).toEqual([principalId]);
  });

  it("pages by display name and refuses a cursor minted under another sort", async () => {
    const page = await list("?limit=1");
    expect(page.statusCode).toBe(200);
    const body = page.json() as { items: MemberRow[]; nextCursor: string | null };
    expect(body.items).toHaveLength(1);
    expect(body.nextCursor).not.toBeNull();

    const next = await list(`?limit=1&cursor=${encodeURIComponent(body.nextCursor!)}`);
    expect(next.statusCode).toBe(200);
    const nextBody = next.json() as { items: MemberRow[] };
    expect(nextBody.items[0]!.principalId).not.toBe(body.items[0]!.principalId);
    expect(
      nextBody.items[0]!.displayName >= body.items[0]!.displayName,
    ).toBe(true);

    const resorted = await list(
      `?limit=1&sort=displayName:desc&cursor=${encodeURIComponent(body.nextCursor!)}`,
    );
    expect(resorted.statusCode).toBe(400);
    expect(resorted.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
  });

  /**
   * #260: an ADMIN reads the members of their own branches, the same members
   * the member commands let them reach; DIRECTOR reads everyone.
   */
  it("shows an ADMIN only the members inside their own branches", async () => {
    const arena = await seedWorkspace(ctx.db, `ws-read-scope-${randomUUID().slice(0, 8)}`);
    const wsId = arena.workspace.id;
    const dla = arena.branch.id;
    const [second] = await ctx.db
      .insert(branches)
      .values({ workspaceId: wsId, code: "YDE", name: "Yaoundé" })
      .returning();
    const yde = second!.id;

    const member = (role: "DIRECTOR" | "ADMIN" | "FINANCE" | "DRIVER", scope: "ALL" | string[]) =>
      seedMember(ctx.db, {
        workspaceId: wsId,
        role,
        allBranches: scope === "ALL",
        ...(scope === "ALL" ? {} : { branchIds: scope }),
      });
    const director = await member("DIRECTOR", "ALL");
    const adminDla = await member("ADMIN", [dla]);
    const driverDla = await member("DRIVER", [dla]);
    await member("DRIVER", [yde]);
    await member("DRIVER", [dla, yde]);
    await member("FINANCE", "ALL");

    const tokenOf = async (principalId: string) =>
      (await createSession(ctx.db, { workspaceId: wsId, principalId })).token;

    const asAdmin = await list("?limit=100", await tokenOf(adminDla.principal.id));
    expect(asAdmin.statusCode).toBe(200);
    expect(
      (asAdmin.json() as { items: MemberRow[] }).items.map((item) => item.principalId).sort(),
    ).toEqual([adminDla.principal.id, driverDla.principal.id].sort());

    const asDirector = await list("?limit=100", await tokenOf(director.principal.id));
    expect((asDirector.json() as { items: MemberRow[] }).items).toHaveLength(6);
  });

  it("is for DIRECTOR and ADMIN only", async () => {
    const response = await list("", opsToken);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: "ROLE_FORBIDDEN" } });
  });

  it("requires authentication", async () => {
    const response = await ctx.app.inject({ method: "GET", url: "/v1/members" });
    expect(response.statusCode).toBe(401);
  });

  it("never lists another workspace's members", async () => {
    const other = await seedWorkspace(ctx.db, `ws-read-other-${randomUUID().slice(0, 8)}`);
    const otherAdmin = await seedMember(ctx.db, {
      workspaceId: other.workspace.id,
      role: "ADMIN",
      allBranches: true,
    });
    const otherToken = (
      await createSession(ctx.db, {
        workspaceId: other.workspace.id,
        principalId: otherAdmin.principal.id,
      })
    ).token;

    const mine = (await list("?includeDeactivated=true&limit=100")).json() as {
      items: MemberRow[];
    };
    const theirs = (
      await list("?includeDeactivated=true&limit=100", otherToken)
    ).json() as { items: MemberRow[] };

    expect(theirs.items).toHaveLength(1);
    expect(theirs.items[0]!.principalId).toBe(otherAdmin.principal.id);

    const mineIds = new Set(mine.items.map((item) => item.principalId));
    expect(mineIds.has(otherAdmin.principal.id)).toBe(false);
    for (const item of theirs.items) {
      expect(mineIds.has(item.principalId)).toBe(false);
    }
  });
});
